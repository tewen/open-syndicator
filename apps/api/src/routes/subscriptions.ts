// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Tx } from "@os/db";
import { HttpError, badRequest, conflict, mutate, notFound, read } from "../lib/context";
import {
  type Actor,
  type GateInput,
  type SubscriptionState,
  TransitionError,
  assertTransition,
  countersignBlockers,
  unitsFor,
} from "../domain/subscription";
import type { Principal } from "../policy/policy";
import { lpEntityIds, lpCanViewOffering, type OfferingRow } from "./raise";
import { queueSubscriptionPdf, voidSubscriptionPdfs } from "../domain/subscriptionPdfQueue";

/** SUB-01 digital subscription with in-house e-sign; SUB-02 accreditation. */

export const SUB_DOC_TEMPLATE_VERSION = "sub-doc-v0-draft";
// Placeholder text: original subscription templates must be written with securities counsel (spec §11).
export const ESIGN_CONSENT =
  "I agree to use electronic records and signatures for this subscription, and I intend my typed name below to be my signature.";

interface SubRow {
  id: string;
  commitment_id: string;
  status: SubscriptionState;
  answers_json: Record<string, unknown>;
  accreditation_method: GateInput["accreditationMethod"];
  reps_json: { accredited?: boolean; notThirdPartyFinanced?: boolean };
  funded_cents: bigint | null;
  document_sha256: Buffer | null;
  position_id: string | null;
  signed_at: Date | null;
  countersigned_at: Date | null;
  funded_at: Date | null;
  accepted_at: Date | null;
  created_at: Date;
}

export interface SubContext extends SubRow {
  offering_id: string;
  offering_name: string;
  exemption: "506b" | "506c";
  fund_id: string;
  contact_id: string;
  entity_id: string | null;
  class_id: string | null;
  amount_cents: bigint;
  entity_type: string | null;
  entity_legal_name: string | null;
  accreditation_status: string | null;
  unit_price_cents: bigint | null;
}

export async function loadSub(tx: Tx, id: string, lock = false): Promise<SubContext | null> {
  const [s] = await tx<SubContext[]>`
    SELECT s.*, k.offering_id, o.name AS offering_name, o.exemption, o.fund_id, k.contact_id, k.entity_id, k.class_id, k.amount_cents,
           e.type AS entity_type, e.legal_name AS entity_legal_name, e.accreditation_status, c.unit_price_cents
    FROM subscriptions s
    JOIN commitments k ON k.id = s.commitment_id
    JOIN offerings o ON o.id = k.offering_id
    LEFT JOIN investing_entities e ON e.id = k.entity_id
    LEFT JOIN equity_classes c ON c.id = k.class_id
    WHERE s.id = ${id}
    ${lock ? tx`FOR UPDATE OF s` : tx``}`;
  return s ?? null;
}

const subOut = (s: SubContext) => ({
  id: s.id,
  status: s.status,
  offeringId: s.offering_id,
  offeringName: s.offering_name,
  exemption: s.exemption,
  contactId: s.contact_id,
  entityId: s.entity_id,
  entityLegalName: s.entity_legal_name,
  classId: s.class_id,
  amountCents: s.amount_cents,
  answers: s.answers_json,
  accreditationMethod: s.accreditation_method,
  documentSha256: s.document_sha256?.toString("hex") ?? null,
  positionId: s.position_id,
  signedAt: s.signed_at,
  countersignedAt: s.countersigned_at,
  fundedAt: s.funded_at,
  acceptedAt: s.accepted_at,
  createdAt: s.created_at,
});

/**
 * The canonical document the investor signs: terms + answers, serialized deterministically and hashed.
 * The PDF is rendered from this same content (`subscriptionPdfs.ts`); the hash binds the signature
 * to exactly this content, so any later edit voids it (SUB-01 Sec).
 */
export function subscriptionDocument(s: SubContext): { content: string; sha256: Buffer } {
  const doc = {
    template: SUB_DOC_TEMPLATE_VERSION,
    offering: { id: s.offering_id, name: s.offering_name, exemption: s.exemption },
    subscriber: { entityId: s.entity_id, legalName: s.entity_legal_name, type: s.entity_type },
    classId: s.class_id,
    amountCents: s.amount_cents.toString(),
    answers: sortKeys(s.answers_json),
    accreditation: { method: s.accreditation_method, reps: sortKeys(s.reps_json) },
  };
  const content = JSON.stringify(doc);
  return { content, sha256: createHash("sha256").update(content).digest() };
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  }
  return v;
}

function gateFor(s: SubContext): GateInput {
  return {
    exemption: s.exemption,
    entityType: s.entity_type ?? "individual",
    amountCents: s.amount_cents,
    accreditationMethod: s.accreditation_method,
    accreditationStatus: s.accreditation_status ?? "none",
    minInvestmentReps: {
      accredited: s.reps_json.accredited === true,
      notThirdPartyFinanced: s.reps_json.notThirdPartyFinanced === true,
    },
  };
}

function transitionOrThrow(from: SubscriptionState, to: SubscriptionState, by: Actor, gate?: GateInput) {
  try {
    assertTransition(from, to, by, gate);
  } catch (e) {
    if (e instanceof TransitionError) throw new HttpError(409, "invalid_transition", e.message);
    throw e;
  }
}

export async function lpOwnsSub(tx: Tx, p: Principal, s: SubContext): Promise<boolean> {
  if (s.contact_id === p.contactId) return true;
  const ids = await lpEntityIds(tx, p);
  return s.entity_id !== null && ids.includes(s.entity_id);
}

function sigMeta(req: FastifyRequest) {
  return { ip: req.ip ?? null, ua: req.headers["user-agent"] ?? null };
}

/** On acceptance, create exactly one Position via ledger events (SUB-01 AC, CAP-01 rule). */
async function acceptSubscription(
  tx: Tx,
  p: Principal,
  s: SubContext,
  effectiveDate: string,
): Promise<string> {
  if (s.position_id) return s.position_id;
  if (!s.entity_id || !s.class_id || !s.unit_price_cents)
    throw badRequest("Subscription needs an entity and class before acceptance");
  const funded = s.funded_cents ?? s.amount_cents;
  const units = unitsFor(s.amount_cents, s.unit_price_cents);
  const [pos] = await tx<{ id: string }[]>`
    INSERT INTO positions (organization_id, fund_id, class_id, entity_id, units, commitment_cents, contributed_cents, unfunded_cents,
                           effective_date, subscription_id)
    VALUES (${p.organizationId}, ${s.fund_id}, ${s.class_id}, ${s.entity_id}, ${units}, ${s.amount_cents.toString()}, ${funded.toString()},
            ${(s.amount_cents - funded).toString()}, ${effectiveDate}, ${s.id})
    RETURNING id`;
  await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, units_delta, source_type, source_id, created_by)
           VALUES (${p.organizationId}, ${pos!.id}, 'commitment', ${effectiveDate}, ${s.amount_cents.toString()}, ${units}, 'subscription', ${s.id}, ${p.userId})`;
  if (funded > 0n) {
    await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, source_type, source_id, created_by)
             VALUES (${p.organizationId}, ${pos!.id}, 'contribution', ${effectiveDate}, ${funded.toString()}, 'subscription', ${s.id}, ${p.userId})`;
  }
  await tx`UPDATE contacts SET status = 'investor' WHERE id = ${s.contact_id} AND status <> 'investor'`;
  await tx`UPDATE offering_access SET stage = 'funded' WHERE offering_id = ${s.offering_id} AND contact_id = ${s.contact_id}`;
  return pos!.id;
}

export async function subscriptionRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---------------- GP ----------------
  r.post(
    "/subscriptions",
    {
      schema: {
        body: z.object({
          offeringId: z.uuid(),
          contactId: z.uuid(),
          entityId: z.uuid(),
          classId: z.uuid(),
          amountCents: z.string().regex(/^\d{1,15}$/),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "subscription:write", async (tx, p, audit) => {
        const b = req.body;
        const [ok] = await tx`
          SELECT 1 FROM offerings o JOIN equity_classes c ON c.fund_id = o.fund_id AND c.id = ${b.classId}
          JOIN contact_entity_roles r ON r.contact_id = ${b.contactId} AND r.entity_id = ${b.entityId}
          WHERE o.id = ${b.offeringId}`;
        if (!ok) throw notFound();
        const [k] = await tx<{ id: string }[]>`
          INSERT INTO commitments (organization_id, offering_id, contact_id, entity_id, class_id, amount_cents, type)
          VALUES (${p.organizationId}, ${b.offeringId}, ${b.contactId}, ${b.entityId}, ${b.classId}, ${b.amountCents}, 'hard') RETURNING id`;
        const [s] = await tx<{ id: string }[]>`
          INSERT INTO subscriptions (organization_id, commitment_id, status) VALUES (${p.organizationId}, ${k!.id}, 'invited') RETURNING id`;
        await audit({
          action: "create",
          objectType: "subscription",
          objectId: s!.id,
          diffs: { ...b, status: "invited" },
        });
        return { subscriptionId: s!.id };
      });
      return reply.status(201).send(out);
    },
  );

  r.get(
    "/subscriptions",
    {
      schema: {
        querystring: z.object({ offeringId: z.uuid().optional(), status: z.string().max(30).optional() }),
      },
    },
    async (req) =>
      read(req, "subscription:read", async (tx) => {
        const ids = await tx<{ id: string }[]>`
          SELECT s.id FROM subscriptions s JOIN commitments k ON k.id = s.commitment_id WHERE true
          ${req.query.offeringId ? tx`AND k.offering_id = ${req.query.offeringId}` : tx``}
          ${req.query.status ? tx`AND s.status = ${req.query.status}` : tx``}
          ORDER BY s.created_at`;
        const items = [];
        for (const { id } of ids) {
          const s = (await loadSub(tx, id))!;
          items.push({
            ...subOut(s),
            countersignBlockers: s.status === "signed" ? countersignBlockers(gateFor(s)) : [],
          });
        }
        return { items };
      }),
  );

  /** GP-driven transitions: countersign, funding_pending, funded, accepted, declined, reopen. */
  r.post(
    "/subscriptions/:id/transition",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          to: z.enum([
            "started",
            "countersigned",
            "funding_pending",
            "funded",
            "accepted",
            "declined",
            "withdrawn",
          ]),
          fundedCents: z
            .string()
            .regex(/^\d{1,15}$/)
            .optional(),
          effectiveDate: z.iso.date().optional(),
          reason: z.string().max(500).optional(),
        }),
      },
    },
    async (req) => {
      const action = req.body.to === "countersigned" ? "subscription:countersign" : "subscription:write";
      return mutate(req, action, async (tx, p, audit) => {
        const s = await loadSub(tx, req.params.id, true);
        if (!s) throw notFound();
        const to = req.body.to;
        transitionOrThrow(s.status, to, "gp", to === "countersigned" ? gateFor(s) : undefined);
        const today = new Date().toISOString().slice(0, 10);
        if (to === "started") {
          // Reopening a signed subscription voids existing signatures (SUB-01 Sec).
          await tx`UPDATE signatures SET voided_at = now(), void_reason = ${req.body.reason ?? "reopened by GP"}
                   WHERE subscription_id = ${s.id} AND voided_at IS NULL`;
          await tx`UPDATE subscriptions SET status = 'started', signed_at = NULL, document_sha256 = NULL WHERE id = ${s.id}`;
          await voidSubscriptionPdfs(tx, s.id);
        } else if (to === "countersigned") {
          const [u] = await tx<
            { display_name: string | null; email: string }[]
          >`SELECT display_name, email FROM users WHERE id = ${p.userId}`;
          await tx`INSERT INTO signatures (organization_id, subscription_id, signer_user_id, signer_role, signer_name, consent_text,
                                           consented_at, document_sha256, ip, user_agent)
                   VALUES (${p.organizationId}, ${s.id}, ${p.userId}, 'gp', ${u!.display_name ?? u!.email}, ${ESIGN_CONSENT}, now(),
                           ${s.document_sha256!}, ${sigMeta(req).ip}, ${sigMeta(req).ua})`;
          await tx`UPDATE subscriptions SET status = 'countersigned', countersigned_at = now() WHERE id = ${s.id}`;
          await queueSubscriptionPdf(tx, p.organizationId, s.id, "countersigned", s.document_sha256!, null);
        } else if (to === "funded") {
          const funded = req.body.fundedCents ?? s.amount_cents.toString();
          if (BigInt(funded) > s.amount_cents) throw badRequest("Funded amount exceeds the commitment");
          await tx`UPDATE subscriptions SET status = 'funded', funded_at = now(), funded_cents = ${funded} WHERE id = ${s.id}`;
        } else if (to === "accepted") {
          const positionId = await acceptSubscription(
            tx,
            p,
            s,
            req.body.effectiveDate ?? s.funded_at?.toISOString().slice(0, 10) ?? today,
          );
          await tx`UPDATE subscriptions SET status = 'accepted', accepted_at = now(), position_id = ${positionId} WHERE id = ${s.id}`;
        } else {
          await tx`UPDATE subscriptions SET status = ${to} WHERE id = ${s.id}`;
          if (to === "declined" || to === "withdrawn")
            await tx`UPDATE commitments SET status = ${to} WHERE id = ${s.commitment_id}`;
        }
        await audit({
          action: "state_change",
          objectType: "subscription",
          objectId: s.id,
          diffs: { status: { from: s.status, to }, reason: req.body.reason },
        });
        return { subscription: subOut((await loadSub(tx, s.id))!) };
      });
    },
  );

  /** Bulk countersign. All-or-nothing; blocked subscriptions are reported, not skipped silently. */
  r.post(
    "/subscriptions/countersign",
    { schema: { body: z.object({ ids: z.array(z.uuid()).min(1).max(500) }) } },
    async (req) =>
      mutate(req, "subscription:countersign", async (tx, p, audit) => {
        const [u] = await tx<
          { display_name: string | null; email: string }[]
        >`SELECT display_name, email FROM users WHERE id = ${p.userId}`;
        const problems: { id: string; reason: string }[] = [];
        const subs: SubContext[] = [];
        for (const id of req.body.ids) {
          const s = await loadSub(tx, id, true);
          if (!s) {
            problems.push({ id, reason: "not found" });
            continue;
          }
          try {
            assertTransition(s.status, "countersigned", "gp", gateFor(s));
            subs.push(s);
          } catch (e) {
            problems.push({ id, reason: (e as Error).message });
          }
        }
        if (problems.length) throw new HttpError(409, "countersign_blocked", JSON.stringify(problems));
        for (const s of subs) {
          await tx`INSERT INTO signatures (organization_id, subscription_id, signer_user_id, signer_role, signer_name, consent_text,
                                           consented_at, document_sha256, ip, user_agent)
                   VALUES (${p.organizationId}, ${s.id}, ${p.userId}, 'gp', ${u!.display_name ?? u!.email}, ${ESIGN_CONSENT}, now(),
                           ${s.document_sha256!}, ${sigMeta(req).ip}, ${sigMeta(req).ua})`;
          await tx`UPDATE subscriptions SET status = 'countersigned', countersigned_at = now() WHERE id = ${s.id}`;
          await queueSubscriptionPdf(tx, p.organizationId, s.id, "countersigned", s.document_sha256!, null);
        }
        await audit({
          action: "state_change",
          objectType: "subscription",
          diffs: { countersigned: req.body.ids },
        });
        return { countersigned: subs.length };
      }),
  );

  // ---------------- LP ----------------
  r.get("/lp/subscriptions", async (req) =>
    read(req, "lp:portal", async (tx, p) => {
      const entityIds = await lpEntityIds(tx, p);
      const rows = await tx<{ id: string }[]>`
        SELECT s.id FROM subscriptions s JOIN commitments k ON k.id = s.commitment_id
        WHERE k.contact_id = ${p.contactId ?? null} OR k.entity_id = ANY(${entityIds}::uuid[]) ORDER BY s.created_at`;
      const items = [];
      for (const { id } of rows) items.push(subOut((await loadSub(tx, id))!));
      return { items };
    }),
  );

  /** Convert a soft commitment into a hard one and start a subscription (RAISE-02 → SUB-01). */
  r.post(
    "/lp/commitments/:id/subscribe",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          entityId: z.uuid(),
          classId: z.uuid(),
          amountCents: z
            .string()
            .regex(/^\d{1,15}$/)
            .optional(),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "lp:subscribe", async (tx, p, audit) => {
        const [k] = await tx<
          {
            id: string;
            offering_id: string;
            contact_id: string;
            amount_cents: bigint;
            type: string;
            status: string;
          }[]
        >`
          SELECT * FROM commitments WHERE id = ${req.params.id} FOR UPDATE`;
        if (!k || k.contact_id !== p.contactId) throw notFound();
        if (k.type !== "soft" || k.status !== "active")
          throw conflict("Only an active soft commitment can be converted");
        const [o] = await tx<OfferingRow[]>`SELECT * FROM offerings WHERE id = ${k.offering_id}`;
        if (!o || !(await lpCanViewOffering(tx, p, o))) throw notFound();
        if (!(await lpEntityIds(tx, p)).includes(req.body.entityId)) throw notFound();
        const [cls] =
          await tx`SELECT 1 FROM equity_classes WHERE id = ${req.body.classId} AND fund_id = ${o.fund_id}`;
        if (!cls) throw notFound();
        await tx`UPDATE commitments SET status = 'converted' WHERE id = ${k.id}`;
        const [hard] = await tx<{ id: string }[]>`
          INSERT INTO commitments (organization_id, offering_id, contact_id, entity_id, class_id, amount_cents, type)
          VALUES (${p.organizationId}, ${o.id}, ${k.contact_id}, ${req.body.entityId}, ${req.body.classId},
                  ${req.body.amountCents ?? k.amount_cents.toString()}, 'hard') RETURNING id`;
        const [s] = await tx<{ id: string }[]>`
          INSERT INTO subscriptions (organization_id, commitment_id, status) VALUES (${p.organizationId}, ${hard!.id}, 'started') RETURNING id`;
        await tx`UPDATE offering_access SET stage = 'subscribed' WHERE offering_id = ${o.id} AND contact_id = ${k.contact_id}`;
        await audit({
          action: "create",
          objectType: "subscription",
          objectId: s!.id,
          diffs: { from_commitment: k.id, status: "started" },
        });
        return { subscriptionId: s!.id };
      });
      return reply.status(201).send(out);
    },
  );

  async function lpSub(tx: Tx, p: Principal, id: string): Promise<SubContext> {
    const s = await loadSub(tx, id, true);
    if (!s || !(await lpOwnsSub(tx, p, s))) throw notFound();
    return s;
  }

  r.post("/lp/subscriptions/:id/start", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "lp:subscribe", async (tx, p, audit) => {
      const s = await lpSub(tx, p, req.params.id);
      transitionOrThrow(s.status, "started", "lp");
      await tx`UPDATE subscriptions SET status = 'started' WHERE id = ${s.id}`;
      await audit({
        action: "state_change",
        objectType: "subscription",
        objectId: s.id,
        diffs: { status: { from: s.status, to: "started" } },
      });
      return { ok: true };
    }),
  );

  r.patch(
    "/lp/subscriptions/:id",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          answers: z
            .record(z.string().max(100), z.union([z.string().max(2000), z.boolean(), z.number()]))
            .optional(),
          accreditationMethod: z.enum(["self_cert", "min_investment"]).optional(),
          reps: z.object({ accredited: z.boolean(), notThirdPartyFinanced: z.boolean() }).optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "lp:subscribe", async (tx, p, audit) => {
        const s = await lpSub(tx, p, req.params.id);
        // Answers are editable only before submission; signed documents are immutable.
        if (s.status !== "started") throw conflict("This subscription can't be edited in its current state");
        const cols: Record<string, unknown> = {};
        if (req.body.answers) cols.answers_json = { ...s.answers_json, ...req.body.answers };
        if (req.body.accreditationMethod) cols.accreditation_method = req.body.accreditationMethod;
        if (req.body.reps) cols.reps_json = req.body.reps;
        if (Object.keys(cols).length === 0) throw badRequest("Nothing to update");
        await tx`UPDATE subscriptions SET ${tx(cols)} WHERE id = ${s.id}`;
        await audit({
          action: "update",
          objectType: "subscription",
          objectId: s.id,
          diffs: { fields: Object.keys(cols) },
        });
        return { subscription: subOut((await loadSub(tx, s.id))!) };
      }),
  );

  r.post("/lp/subscriptions/:id/submit", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "lp:subscribe", async (tx, p, audit) => {
      const s = await lpSub(tx, p, req.params.id);
      transitionOrThrow(s.status, "submitted", "lp");
      if (!s.accreditation_method) throw badRequest("Choose how you're accredited before submitting");
      if (s.accreditation_method === "self_cert" && s.entity_id) {
        await tx`UPDATE investing_entities SET accreditation_status = 'self_certified'
                 WHERE id = ${s.entity_id} AND accreditation_status IN ('none', 'expired')`;
      }
      const { sha256 } = subscriptionDocument(s);
      await tx`UPDATE subscriptions SET status = 'submitted', document_sha256 = ${sha256} WHERE id = ${s.id}`;
      await audit({
        action: "state_change",
        objectType: "subscription",
        objectId: s.id,
        diffs: { status: { from: s.status, to: "submitted" } },
      });
      return {
        documentSha256: sha256.toString("hex"),
        document: subscriptionDocument(s).content,
        consentText: ESIGN_CONSENT,
      };
    }),
  );

  /**
   * E-sign (ESIGN/UETA): the signer consents to electronic records, types their name (intent), is
   * authenticated (attribution), and echoes the hash of the exact document they reviewed (integrity).
   */
  r.post(
    "/lp/subscriptions/:id/sign",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          consent: z.literal(true),
          signerName: z.string().min(2).max(200),
          documentSha256: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      },
    },
    async (req) =>
      mutate(req, "lp:sign", async (tx, p, audit) => {
        const s = await lpSub(tx, p, req.params.id);
        transitionOrThrow(s.status, "signed", "lp");
        const current = subscriptionDocument(s).sha256;
        if (
          !s.document_sha256 ||
          !current.equals(s.document_sha256) ||
          current.toString("hex") !== req.body.documentSha256
        ) {
          throw conflict("The document changed since you reviewed it. Review it again before signing.");
        }
        await tx`INSERT INTO signatures (organization_id, subscription_id, signer_user_id, signer_role, signer_name, consent_text,
                                         consented_at, document_sha256, ip, user_agent)
                 VALUES (${p.organizationId}, ${s.id}, ${p.userId}, 'lp', ${req.body.signerName}, ${ESIGN_CONSENT}, now(),
                         ${current}, ${sigMeta(req).ip}, ${sigMeta(req).ua})`;
        await tx`UPDATE subscriptions SET status = 'signed', signed_at = now() WHERE id = ${s.id}`;
        await queueSubscriptionPdf(
          tx,
          p.organizationId,
          s.id,
          "signed",
          current,
          subscriptionDocument(s).content,
        );
        await audit({
          action: "state_change",
          objectType: "subscription",
          objectId: s.id,
          diffs: { status: { from: s.status, to: "signed" } },
        });
        return { ok: true };
      }),
  );

  r.post("/lp/subscriptions/:id/withdraw", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "lp:subscribe", async (tx, p, audit) => {
      const s = await lpSub(tx, p, req.params.id);
      transitionOrThrow(s.status, "withdrawn", "lp");
      await tx`UPDATE subscriptions SET status = 'withdrawn' WHERE id = ${s.id}`;
      await tx`UPDATE commitments SET status = 'withdrawn' WHERE id = ${s.commitment_id}`;
      await audit({
        action: "state_change",
        objectType: "subscription",
        objectId: s.id,
        diffs: { status: { from: s.status, to: "withdrawn" } },
      });
      return { ok: true };
    }),
  );
}
