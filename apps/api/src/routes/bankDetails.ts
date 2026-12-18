// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Tx } from "@os/db";
import { isValidRoutingNumber } from "@os/nacha";
import type { FieldCipher } from "../crypto/fieldEncryption";
import { conflict, mutate, notFound, read } from "../lib/context";
import { canAccessFund, type Principal } from "../policy/policy";
import { lpEntityIds } from "./raise";

/**
 * DIST-03 bank details, confirmed per distribution (QUESTIONS.md #39). Nothing stays on file between
 * distributions: the GP asks, each investing entity confirms the account for that payment, and the
 * account number is erased once the payment is recorded (or after 30 days). See migration 0019.
 */

/** Distribution states in which bank details can be requested, entered and exported. */
export const BANK_DETAIL_STATUSES = ["confirmed", "authorized", "sending", "partially_failed"];

/** A new or changed account can't be paid until this long after it was entered (PORT-03). */
const HOLD_HOURS = 24;

export const bankDetailsBody = z.object({
  routingNumber: z
    .string()
    .regex(/^\d{9}$/, "Routing numbers are 9 digits")
    .refine(isValidRoutingNumber, "That routing number isn't valid. Check it against a check or your bank."),
  accountNumber: z.string().regex(/^\d{4,17}$/, "Account numbers are 4 to 17 digits"),
  accountType: z.enum(["checking", "savings"]),
});
type BankDetailsBody = z.infer<typeof bankDetailsBody>;

export interface BankDetailsStatus {
  /**
   * not_needed: not paid by ACH, or nothing left to pay. needed: no details yet. confirmed: entered
   * (paid once past usableAfter). erased: paid, so the account number is gone.
   */
  state: "not_needed" | "needed" | "confirmed" | "erased";
  routingNumber: string | null;
  accountLast4: string | null;
  accountType: string | null;
  /** null when this investor has no earlier confirmation to compare with. */
  matchesPrevious: boolean | null;
  confirmedAs: "investor" | "sponsor" | null;
  confirmedAt: Date | null;
  usableAfter: Date | null;
}

interface EntityRow {
  distribution_id: string;
  entity_id: string;
  legal_name: string;
  distribution_method: string;
  unpaid_cents: bigint;
  routing_number: string | null;
  account_last4: string | null;
  account_type: string | null;
  matches_previous: boolean | null;
  confirmed_as: "investor" | "sponsor" | null;
  confirmed_at: Date | null;
  usable_after: Date | null;
  erased_at: Date | null;
}

/** One row per investing entity paid in the distributions, with its live confirmation if any. */
async function entityRows(tx: Tx, where: { distributionIds: string[]; entityIds?: string[] }) {
  return tx<EntityRow[]>`
    SELECT l.distribution_id, e.id AS entity_id, e.legal_name, e.distribution_method,
           coalesce(sum(l.net_cents) FILTER (WHERE l.payment_id IS NULL), 0)::bigint AS unpaid_cents,
           c.routing_number, c.account_last4, c.account_type, c.matches_previous, c.confirmed_as, c.confirmed_at,
           c.usable_after, c.erased_at
    FROM distribution_line_items l
    JOIN positions pos ON pos.id = l.position_id
    JOIN investing_entities e ON e.id = pos.entity_id
    LEFT JOIN distribution_bank_confirmations c
      ON c.distribution_id = l.distribution_id AND c.entity_id = e.id AND c.superseded_at IS NULL
    WHERE l.distribution_id = ANY(${where.distributionIds}::uuid[])
      ${where.entityIds ? tx`AND e.id = ANY(${where.entityIds}::uuid[])` : tx``}
    GROUP BY l.distribution_id, e.id, c.id
    ORDER BY e.legal_name, e.id`;
}

function status(r: EntityRow): BankDetailsStatus {
  if (r.confirmed_at) {
    return {
      state: r.erased_at ? "erased" : "confirmed",
      routingNumber: r.routing_number,
      accountLast4: r.account_last4,
      accountType: r.account_type,
      matchesPrevious: r.matches_previous,
      confirmedAs: r.confirmed_as,
      confirmedAt: r.confirmed_at,
      usableAfter: r.usable_after,
    };
  }
  return {
    state: r.distribution_method === "ach" && r.unpaid_cents > 0n ? "needed" : "not_needed",
    routingNumber: null,
    accountLast4: null,
    accountType: null,
    matchesPrevious: null,
    confirmedAs: null,
    confirmedAt: null,
    usableAfter: null,
  };
}

/** The GP's per-investor view for a distribution detail. */
export async function distributionBankDetails(tx: Tx, distributionId: string) {
  const rows = await entityRows(tx, { distributionIds: [distributionId] });
  return rows.map((r) => ({
    entityId: r.entity_id,
    legalName: r.legal_name,
    distributionMethod: r.distribution_method,
    unpaidCents: r.unpaid_cents,
    ...status(r),
  }));
}

interface Target {
  distribution_id: string;
  fund_id: string;
  status: string;
  requested: boolean;
  entity_id: string;
  unpaid_cents: bigint;
}

/** The distribution and entity, if the entity has unpaid ACH money in it. Locks the distribution. */
async function target(tx: Tx, distributionId: string, entityId: string): Promise<Target | undefined> {
  const [d] = await tx<{ id: string; fund_id: string; status: string; requested: boolean }[]>`
    SELECT id, fund_id, status, bank_details_requested_at IS NOT NULL AS requested
    FROM distributions WHERE id = ${distributionId} FOR UPDATE`;
  if (!d) return undefined;
  const [e] = await tx<{ unpaid_cents: bigint }[]>`
    SELECT coalesce(sum(l.net_cents), 0)::bigint AS unpaid_cents
    FROM distribution_line_items l
    JOIN positions pos ON pos.id = l.position_id
    JOIN investing_entities e ON e.id = pos.entity_id
    WHERE l.distribution_id = ${d.id} AND e.id = ${entityId} AND l.payment_id IS NULL AND e.distribution_method = 'ach'`;
  if (!e || e.unpaid_cents <= 0n) return undefined;
  return {
    distribution_id: d.id,
    fund_id: d.fund_id,
    status: d.status,
    requested: d.requested,
    entity_id: entityId,
    unpaid_cents: e.unpaid_cents,
  };
}

async function confirm(
  tx: Tx,
  p: Principal,
  cipher: FieldCipher,
  t: Target,
  body: BankDetailsBody,
  as: "investor" | "sponsor",
) {
  if (!BANK_DETAIL_STATUSES.includes(t.status))
    throw conflict("This distribution isn't accepting bank details right now");
  const org = p.organizationId;
  const fingerprint = cipher.bankFingerprint(body.routingNumber, body.accountNumber, org);
  // Compared with the account this investor confirmed for its most recent other distribution.
  const [prev] = await tx<{ account_fingerprint: Buffer }[]>`
    SELECT account_fingerprint FROM distribution_bank_confirmations
    WHERE entity_id = ${t.entity_id} AND distribution_id <> ${t.distribution_id} AND superseded_at IS NULL
    ORDER BY confirmed_at DESC LIMIT 1`;
  const matches = prev ? cipher.blindIndexEquals(prev.account_fingerprint, fingerprint) : null;
  const [current] = await tx<{ id: string; account_fingerprint: Buffer; usable_after: Date }[]>`
    SELECT id, account_fingerprint, usable_after FROM distribution_bank_confirmations
    WHERE distribution_id = ${t.distribution_id} AND entity_id = ${t.entity_id} AND superseded_at IS NULL FOR UPDATE`;
  // Re-entering the same account keeps its place in the hold; a different one starts it again.
  const sameAsCurrent = current ? cipher.blindIndexEquals(current.account_fingerprint, fingerprint) : false;
  const usableAfter =
    matches === true
      ? new Date()
      : sameAsCurrent
        ? current!.usable_after
        : new Date(Date.now() + HOLD_HOURS * 3600_000);
  if (current) {
    await tx`UPDATE distribution_bank_confirmations SET superseded_at = now(), account_enc = NULL, erased_at = now()
             WHERE id = ${current.id}`;
  }
  const last4 = body.accountNumber.slice(-4);
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO distribution_bank_confirmations (organization_id, distribution_id, entity_id, routing_number, account_type,
      account_last4, account_enc, account_fingerprint, matches_previous, confirmed_by, confirmed_as, usable_after)
    VALUES (${org}, ${t.distribution_id}, ${t.entity_id}, ${body.routingNumber}, ${body.accountType}, ${last4},
            ${await cipher.encrypt(body.accountNumber, org)}, ${fingerprint}, ${matches}, ${p.userId}, ${as}, ${usableAfter})
    RETURNING id`;
  // Every owner and signer is told, so a change made from a stolen login doesn't go unnoticed. The
  // email names no account details (COMM-01 Sec).
  const recipients = await tx<{ email: string }[]>`
    SELECT DISTINCT ct.email FROM contact_entity_roles r JOIN contacts ct ON ct.id = r.contact_id
    WHERE r.entity_id = ${t.entity_id} AND r.role IN ('owner', 'signer') AND ct.email IS NOT NULL`;
  for (const r of recipients) {
    await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
             VALUES (${org}, ${r.email}, 'distribution_bank_details_confirmed',
                     ${tx.json({ changed: matches !== true, by: as })}, ${`dbc:${row!.id}:${r.email}`})
             ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
  }
  return {
    id: row!.id,
    diffs: {
      distribution_id: t.distribution_id,
      entity_id: t.entity_id,
      routing_number: body.routingNumber,
      account_last4: last4,
      account_type: body.accountType,
      matches_previous: matches,
      confirmed_as: as,
    },
    usableAfter,
  };
}

/** Email owners and signers of investors that still need to confirm (at most once a day each). */
async function queueRequests(tx: Tx, p: Principal, distributionId: string) {
  const rows = await tx<{ entity_id: string; email: string }[]>`
    SELECT DISTINCT e.id AS entity_id, ct.email
    FROM distribution_line_items l
    JOIN positions pos ON pos.id = l.position_id
    JOIN investing_entities e ON e.id = pos.entity_id
    JOIN contact_entity_roles r ON r.entity_id = e.id AND r.role IN ('owner', 'signer')
    JOIN contacts ct ON ct.id = r.contact_id
    WHERE l.distribution_id = ${distributionId} AND l.payment_id IS NULL AND l.net_cents > 0
      AND e.distribution_method = 'ach' AND ct.email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM distribution_bank_confirmations c
                      WHERE c.distribution_id = l.distribution_id AND c.entity_id = e.id AND c.superseded_at IS NULL)`;
  const day = new Date().toISOString().slice(0, 10);
  let queued = 0;
  for (const r of rows) {
    const res = await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
             VALUES (${p.organizationId}, ${r.email}, 'distribution_bank_details_request', '{}',
                     ${`dbr:${distributionId}:${r.entity_id}:${r.email}:${day}`})
             ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
    queued += res.count;
  }
  return { investors: new Set(rows.map((r) => r.entity_id)).size, emails: queued };
}

export async function bankDetailsRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const cipher = app.config.cipher;

  // ---------------- GP ----------------
  /** Ask investors for their bank details. Asking again sends a reminder to those who haven't. */
  r.post(
    "/distributions/:id/bank-details/request",
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (req) =>
      mutate(req, "distribution:write", async (tx, p, audit) => {
        const [d] = await tx<{ id: string; fund_id: string; status: string }[]>`
          SELECT id, fund_id, status FROM distributions WHERE id = ${req.params.id} FOR UPDATE`;
        if (!d || !canAccessFund(p, d.fund_id)) throw notFound();
        if (!BANK_DETAIL_STATUSES.includes(d.status))
          throw conflict("Confirm the distribution before asking investors for bank details");
        await tx`UPDATE distributions SET bank_details_requested_at = coalesce(bank_details_requested_at, now()) WHERE id = ${d.id}`;
        const sent = await queueRequests(tx, p, d.id);
        await audit({
          action: "update",
          objectType: "distribution",
          objectId: d.id,
          diffs: { bank_details_requested: sent },
        });
        return sent;
      }),
  );

  /** The sponsor enters details an investor gave them directly (by phone, say). Same hold and notice. */
  r.put(
    "/distributions/:id/entities/:entityId/bank-details",
    { schema: { params: z.object({ id: z.uuid(), entityId: z.uuid() }), body: bankDetailsBody } },
    async (req) =>
      mutate(req, "bank:write", async (tx, p, audit) => {
        const t = await target(tx, req.params.id, req.params.entityId);
        if (!t || !canAccessFund(p, t.fund_id)) throw notFound();
        const out = await confirm(tx, p, cipher, t, req.body, "sponsor");
        await audit({
          action: "update",
          objectType: "distribution_bank_confirmation",
          objectId: out.id,
          diffs: out.diffs,
        });
        return { usableAfter: out.usableAfter };
      }),
  );

  // ---------------- LP ----------------
  /** Distributions waiting on (or holding) this investor's bank details. */
  r.get("/lp/bank-details", async (req) =>
    read(req, "lp:portal", async (tx, p) => {
      if (p.role === "lp_delegate") return { items: [] };
      const entityIds = await lpEntityIds(tx, p);
      const dists = await tx<{ id: string; distribution_date: string; fund_name: string }[]>`
        SELECT DISTINCT d.id, d.distribution_date::text, f.name AS fund_name
        FROM distributions d JOIN funds f ON f.id = d.fund_id
        JOIN distribution_line_items l ON l.distribution_id = d.id
        JOIN positions pos ON pos.id = l.position_id
        WHERE pos.entity_id = ANY(${entityIds}::uuid[]) AND d.bank_details_requested_at IS NOT NULL
          AND d.status::text = ANY(${BANK_DETAIL_STATUSES}::text[])`;
      const byId = new Map(dists.map((d) => [d.id, d]));
      const rows = await entityRows(tx, { distributionIds: [...byId.keys()], entityIds });
      return {
        items: rows
          .filter((r) => r.distribution_method === "ach" && r.unpaid_cents > 0n)
          .map((r) => {
            const d = byId.get(r.distribution_id)!;
            return {
              distributionId: r.distribution_id,
              fundName: d.fund_name,
              distributionDate: d.distribution_date,
              entityId: r.entity_id,
              entityName: r.legal_name,
              amountCents: r.unpaid_cents,
              bankDetails: status(r),
            };
          })
          .sort((a, b) => a.distributionDate.localeCompare(b.distributionDate)),
      };
    }),
  );

  r.put(
    "/lp/bank-details/:distributionId/:entityId",
    {
      schema: { params: z.object({ distributionId: z.uuid(), entityId: z.uuid() }), body: bankDetailsBody },
    },
    async (req) =>
      mutate(req, "lp:bank", async (tx, p, audit) => {
        const entityIds = await lpEntityIds(tx, p);
        if (!entityIds.includes(req.params.entityId)) throw notFound();
        const t = await target(tx, req.params.distributionId, req.params.entityId);
        if (!t || !t.requested) throw notFound();
        const out = await confirm(tx, p, cipher, t, req.body, "investor");
        await audit({
          action: "update",
          objectType: "distribution_bank_confirmation",
          objectId: out.id,
          diffs: out.diffs,
        });
        return { usableAfter: out.usableAfter };
      }),
  );
}

/**
 * One ACH entry per investor: the unpaid lines' total, for investors whose details are past their
 * hold. Returns the decrypted account numbers; never log or store the result.
 */
export async function revealForExport(tx: Tx, cipher: FieldCipher, orgId: string, distributionId: string) {
  const rows = await tx<
    {
      entity_id: string;
      net_cents: bigint;
      legal_name: string;
      routing_number: string;
      account_type: string;
      account_enc: Buffer;
    }[]
  >`
    SELECT e.id AS entity_id, sum(l.net_cents)::bigint AS net_cents, e.legal_name, c.routing_number, c.account_type,
           c.account_enc
    FROM distribution_line_items l
    JOIN positions pos ON pos.id = l.position_id
    JOIN investing_entities e ON e.id = pos.entity_id
    JOIN distribution_bank_confirmations c
      ON c.distribution_id = l.distribution_id AND c.entity_id = e.id AND c.superseded_at IS NULL
    WHERE l.distribution_id = ${distributionId} AND l.payment_id IS NULL AND e.distribution_method = 'ach'
      AND c.account_enc IS NOT NULL AND c.usable_after <= now()
    GROUP BY e.id, c.id
    HAVING sum(l.net_cents) > 0
    ORDER BY min(pos.effective_date), e.id`;
  const out = [];
  for (const r of rows) {
    out.push({
      entityId: r.entity_id,
      netCents: r.net_cents,
      legalName: r.legal_name,
      routingNumber: r.routing_number,
      accountType: r.account_type,
      accountNumber: await cipher.decrypt(r.account_enc, orgId),
    });
  }
  return out;
}

/** Erase account numbers of investors with nothing left to pay in this distribution. */
export async function eraseWhenPaid(tx: Tx, distributionId: string) {
  await tx`
    UPDATE distribution_bank_confirmations c SET account_enc = NULL, erased_at = now()
    WHERE c.distribution_id = ${distributionId} AND c.account_enc IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM distribution_line_items l JOIN positions pos ON pos.id = l.position_id
        WHERE l.distribution_id = c.distribution_id AND pos.entity_id = c.entity_id AND l.payment_id IS NULL AND l.net_cents > 0)`;
}
