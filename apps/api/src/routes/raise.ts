// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { withTenant, type Tx } from "@os/db";
import { hashToken } from "../auth/sessions";
import { badRequest, conflict, mutate, notFound, read } from "../lib/context";
import { diff } from "../lib/audit";
import { canAccessOffering, type Principal } from "../policy/policy";
import { camelRows } from "../lib/case";

/** RAISE-01 deal rooms, RAISE-02 soft commitments, CRM-02 invitations. */

const cents = z.string().regex(/^\d{1,15}$/, "integer cents");
const noHtml = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !/<\s*\/?\s*(script|iframe|object|embed|style)/i.test(s), "Unsafe HTML is not allowed");

const offeringInput = z.object({
  fundId: z.uuid(),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,80}$/),
  name: noHtml(200).min(1),
  summary: noHtml(2000).nullish(),
  bodyMarkdown: noHtml(100_000).nullish(),
  keyTerms: z.record(z.string().max(100), z.string().max(500)).optional(),
  exemption: z.enum(["506b", "506c"]).default("506b"),
  status: z.enum(["draft", "private", "published", "closed"]).default("draft"),
  minInvestmentCents: cents.nullish(),
  targetRaiseCents: cents.nullish(),
  softCommitLimitCents: cents.nullish(),
  visibility: z.object({ tags: z.array(z.string().max(50)).max(50).optional() }).optional(),
  fundingInstructions: z.record(z.string().max(50), z.string().max(500)).optional(),
});

export interface OfferingRow {
  id: string;
  fund_id: string;
  slug: string;
  name: string;
  summary: string | null;
  body_markdown: string | null;
  key_terms_json: Record<string, string>;
  exemption: "506b" | "506c";
  status: "draft" | "private" | "published" | "closed";
  min_investment_cents: bigint | null;
  target_raise_cents: bigint | null;
  soft_commit_limit_cents: bigint | null;
  visibility_rules_json: { tags?: string[] };
  funding_instructions_json: Record<string, string>;
  created_at: Date;
}

const offeringOut = (o: OfferingRow, opts: { includeFunding: boolean }) => ({
  id: o.id,
  fundId: o.fund_id,
  slug: o.slug,
  name: o.name,
  summary: o.summary,
  bodyMarkdown: o.body_markdown,
  keyTerms: o.key_terms_json,
  exemption: o.exemption,
  status: o.status,
  minInvestmentCents: o.min_investment_cents,
  targetRaiseCents: o.target_raise_cents,
  softCommitLimitCents: o.soft_commit_limit_cents,
  visibility: o.visibility_rules_json,
  // Wire instructions are only shown to authenticated, authorized viewers (CAP-03).
  ...(opts.includeFunding ? { fundingInstructions: o.funding_instructions_json } : {}),
});

function offeringColumns(b: Partial<z.infer<typeof offeringInput>>) {
  const c: Record<string, unknown> = {};
  if (b.fundId !== undefined) c.fund_id = b.fundId;
  if (b.slug !== undefined) c.slug = b.slug;
  if (b.name !== undefined) c.name = b.name;
  if (b.summary !== undefined) c.summary = b.summary;
  if (b.bodyMarkdown !== undefined) c.body_markdown = b.bodyMarkdown;
  if (b.keyTerms !== undefined) c.key_terms_json = b.keyTerms;
  if (b.exemption !== undefined) c.exemption = b.exemption;
  if (b.status !== undefined) c.status = b.status;
  if (b.minInvestmentCents !== undefined) c.min_investment_cents = b.minInvestmentCents;
  if (b.targetRaiseCents !== undefined) c.target_raise_cents = b.targetRaiseCents;
  if (b.softCommitLimitCents !== undefined) c.soft_commit_limit_cents = b.softCommitLimitCents;
  if (b.visibility !== undefined) c.visibility_rules_json = b.visibility;
  return c;
}

/** Entities the LP principal owns or signs for. Every LP object check goes through this. */
export async function lpEntityIds(tx: Tx, p: Principal): Promise<string[]> {
  if (!p.contactId) return [];
  // Delegates (CPA/advisor) reach entities through a 'delegate' role; owners and signers directly.
  const roles = p.role === "lp_delegate" ? ["delegate"] : ["owner", "signer"];
  const rows = await tx<{ entity_id: string }[]>`
    SELECT entity_id FROM contact_entity_roles WHERE contact_id = ${p.contactId} AND role = ANY(${roles}::contact_entity_role_type[])`;
  return rows.map((r) => r.entity_id);
}

/**
 * Can this LP see the offering? A 506(b) offering requires explicit GP approval for the contact
 * (pre-existing relationship). A 506(c) offering that is published is visible to any logged-in LP;
 * a private one needs approval or a matching tag.
 */
export async function lpCanViewOffering(tx: Tx, p: Principal, o: OfferingRow): Promise<boolean> {
  if (!p.contactId || o.status === "draft") return false;
  const [access] =
    await tx`SELECT 1 FROM offering_access WHERE offering_id = ${o.id} AND contact_id = ${p.contactId} AND stage <> 'declined'`;
  if (access) return true;
  if (o.exemption === "506b") return false;
  if (o.status === "published") return true;
  const tags = o.visibility_rules_json.tags ?? [];
  if (tags.length === 0) return false;
  const [c] = await tx`SELECT 1 FROM contacts WHERE id = ${p.contactId} AND tags && ${tags}::text[]`;
  return !!c;
}

async function offeringStats(tx: Tx, offeringId: string) {
  const [s] = await tx<
    { soft_total: bigint; soft_count: number; hard_total: bigint; converted: number; ever_soft: number }[]
  >`
    SELECT
      coalesce(sum(amount_cents) FILTER (WHERE type = 'soft' AND status = 'active'), 0)::bigint AS soft_total,
      count(*) FILTER (WHERE type = 'soft' AND status = 'active')::int AS soft_count,
      coalesce(sum(amount_cents) FILTER (WHERE type = 'hard' AND status = 'active'), 0)::bigint AS hard_total,
      count(*) FILTER (WHERE type = 'soft' AND status = 'converted')::int AS converted,
      count(*) FILTER (WHERE type = 'soft')::int AS ever_soft
    FROM commitments WHERE offering_id = ${offeringId}`;
  return {
    softCommittedCents: s!.soft_total,
    softCommitCount: s!.soft_count,
    hardCommittedCents: s!.hard_total,
    // RAISE-02 AC: soft total, count and conversion rate.
    softConversionRate: s!.ever_soft === 0 ? null : (s!.converted / s!.ever_soft).toFixed(4),
  };
}

export async function raiseRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---------------- GP: offerings ----------------
  r.get("/offerings", async (req) =>
    read(req, "offering:read", async (tx, p) => {
      const rows = await tx<OfferingRow[]>`SELECT * FROM offerings ORDER BY created_at DESC`;
      const visible = rows.filter((o) => canAccessOffering(p, o.id));
      return {
        items: await Promise.all(
          visible.map(async (o) => ({
            ...offeringOut(o, { includeFunding: true }),
            stats: await offeringStats(tx, o.id),
          })),
        ),
      };
    }),
  );

  r.post("/offerings", { schema: { body: offeringInput } }, async (req, reply) => {
    const out = await mutate(req, "offering:write", async (tx, p, audit) => {
      if (req.body.exemption === "506b" && req.body.status === "published") {
        throw badRequest("A 506(b) offering can't be public. Use status 'private' and approve investors.");
      }
      const cols = { ...offeringColumns(req.body), organization_id: p.organizationId };
      const [o] = await tx<OfferingRow[]>`INSERT INTO offerings ${tx(cols)} RETURNING *`;
      await audit({ action: "create", objectType: "offering", objectId: o!.id, diffs: cols });
      return offeringOut(o!, { includeFunding: true });
    });
    return reply.status(201).send({ offering: out });
  });

  r.get("/offerings/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "offering:read", async (tx, p) => {
      if (!canAccessOffering(p, req.params.id)) throw notFound();
      const [o] = await tx<OfferingRow[]>`SELECT * FROM offerings WHERE id = ${req.params.id}`;
      if (!o) throw notFound();
      const pipeline = await tx`
        SELECT a.contact_id, c.first_name, c.last_name, c.email, a.stage, a.approved_at
        FROM offering_access a JOIN contacts c ON c.id = a.contact_id WHERE a.offering_id = ${o.id} ORDER BY a.approved_at`;
      return {
        offering: offeringOut(o, { includeFunding: true }),
        stats: await offeringStats(tx, o.id),
        pipeline: camelRows(pipeline),
      };
    }),
  );

  r.patch(
    "/offerings/:id",
    { schema: { params: z.object({ id: z.uuid() }), body: offeringInput.partial() } },
    async (req) =>
      mutate(req, "offering:write", async (tx, p, audit) => {
        if (!canAccessOffering(p, req.params.id)) throw notFound();
        const [before] = await tx<
          OfferingRow[]
        >`SELECT * FROM offerings WHERE id = ${req.params.id} FOR UPDATE`;
        if (!before) throw notFound();
        const cols = offeringColumns(req.body);
        const exemption = (cols.exemption as string | undefined) ?? before.exemption;
        const status = (cols.status as string | undefined) ?? before.status;
        if (exemption === "506b" && status === "published") {
          throw badRequest("A 506(b) offering can't be public. Use status 'private' and approve investors.");
        }
        if (Object.keys(cols).length === 0) throw badRequest("Nothing to update");
        const [o] = await tx<
          OfferingRow[]
        >`UPDATE offerings SET ${tx(cols)} WHERE id = ${req.params.id} RETURNING *`;
        await audit({
          action: "update",
          objectType: "offering",
          objectId: o!.id,
          diffs: diff(before as never, cols),
        });
        return { offering: offeringOut(o!, { includeFunding: true }) };
      }),
  );

  /** Wire instructions change: step-up, audit, and an out-of-band notice to all GP admins (CAP-03). */
  r.put(
    "/offerings/:id/funding-instructions",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          wire: z.record(z.string().max(50), z.string().max(200)).optional(),
          check: z.record(z.string().max(50), z.string().max(200)).optional(),
          achEnabled: z.boolean().optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "funding_instructions:write", async (tx, p, audit) => {
        const [o] = await tx<OfferingRow[]>`SELECT * FROM offerings WHERE id = ${req.params.id} FOR UPDATE`;
        if (!o) throw notFound();
        await tx`UPDATE offerings SET funding_instructions_json = ${tx.json(req.body as never)} WHERE id = ${o.id}`;
        const admins = await tx<{ email: string }[]>`
          SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.role = 'gp_admin' AND m.disabled_at IS NULL`;
        for (const a of admins) {
          await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json)
                   VALUES (${p.organizationId}, ${a.email}, 'funding_instructions_changed',
                           ${tx.json({ offeringName: o.name, offeringId: o.id, changedBy: p.userId })})`;
        }
        await audit({
          action: "update",
          objectType: "offering",
          objectId: o.id,
          diffs: { funding_instructions: { changed: true }, bank_details: "changed" },
        });
        return { ok: true, adminsNotified: admins.length };
      }),
  );

  /** Approve a contact to view a private offering (506(b) relationship gating, CRM-02 pipeline). */
  r.post(
    "/offerings/:id/access",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          contactId: z.uuid(),
          stage: z.enum(["lead", "approved", "declined"]).default("approved"),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "offering:write", async (tx, p, audit) => {
        const [o] = await tx`SELECT id FROM offerings WHERE id = ${req.params.id}`;
        const [c] = await tx<
          { relationship_started_at: string | null }[]
        >`SELECT relationship_started_at FROM contacts WHERE id = ${req.body.contactId}`;
        if (!o || !c) throw notFound();
        const [row] = await tx`
          INSERT INTO offering_access (organization_id, offering_id, contact_id, approved_by, stage)
          VALUES (${p.organizationId}, ${o.id as string}, ${req.body.contactId}, ${p.userId}, ${req.body.stage})
          ON CONFLICT (offering_id, contact_id) DO UPDATE SET stage = EXCLUDED.stage, approved_by = EXCLUDED.approved_by, approved_at = now()
          RETURNING id, stage`;
        await audit({
          action: "update",
          objectType: "offering_access",
          objectId: row!.id as string,
          diffs: { contact_id: req.body.contactId, stage: req.body.stage },
        });
        return { access: row, relationshipRecorded: c.relationship_started_at !== null };
      });
      return reply.status(201).send(out);
    },
  );

  r.get("/offerings/:id/commitments", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "commitment:read", async (tx, p) => {
      if (!canAccessOffering(p, req.params.id)) throw notFound();
      const rows = await tx`
        SELECT k.id, k.contact_id, c.first_name, c.last_name, k.entity_id, k.class_id, k.amount_cents, k.type, k.status, k.created_at,
               s.id AS subscription_id, s.status AS subscription_status
        FROM commitments k JOIN contacts c ON c.id = k.contact_id
        LEFT JOIN subscriptions s ON s.commitment_id = k.id
        WHERE k.offering_id = ${req.params.id} ORDER BY k.created_at`;
      return { items: camelRows(rows) };
    }),
  );

  // ---------------- GP: invitations ----------------
  r.post(
    "/invitations",
    {
      schema: {
        body: z.object({
          email: z.email(),
          role: z.enum(["gp_admin", "gp_staff", "gp_readonly", "lp_investor", "lp_delegate"]),
          contactId: z.uuid().optional(),
        }),
      },
    },
    async (req, reply) => {
      const isGpInvite = req.body.role.startsWith("gp_");
      const out = await mutate(req, isGpInvite ? "members:manage" : "contact:write", async (tx, p, audit) => {
        if (!isGpInvite && !req.body.contactId) throw badRequest("LP invitations need a contactId");
        if (req.body.contactId) {
          const [c] = await tx`SELECT id FROM contacts WHERE id = ${req.body.contactId}`;
          if (!c) throw notFound();
        }
        const token = randomBytes(32).toString("base64url");
        const [inv] = await tx<{ id: string }[]>`
          INSERT INTO invitations (organization_id, email, role, contact_id, token_hash, invited_by, expires_at)
          VALUES (${p.organizationId}, ${req.body.email}, ${req.body.role}, ${req.body.contactId ?? null}, ${hashToken(token)},
                  ${p.userId}, now() + interval '14 days') RETURNING id`;
        // CRM-02 AC: the invite email goes out exactly once (dedupe key on the invitation).
        await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
                 VALUES (${p.organizationId}, ${req.body.email}, 'invitation',
                         ${tx.json({ acceptUrl: `${app.config.appOrigin}/invite/${token}` })}, ${"invite:" + inv!.id})
                 ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
        await audit({
          action: "create",
          objectType: "invitation",
          objectId: inv!.id,
          diffs: { email: req.body.email, role: req.body.role },
        });
        // The token is returned only so tests and self-hosters without email can complete the flow.
        return {
          invitationId: inv!.id,
          ...(process.env.NODE_ENV === "production" ? {} : { devToken: token }),
        };
      });
      return reply.status(201).send(out);
    },
  );

  // ---------------- LP: deal rooms and soft commitments ----------------
  r.get("/lp/offerings", async (req) =>
    read(req, "lp:portal", async (tx, p) => {
      const rows = await tx<
        OfferingRow[]
      >`SELECT * FROM offerings WHERE status IN ('private', 'published') ORDER BY created_at DESC`;
      const visible: OfferingRow[] = [];
      for (const o of rows) if (await lpCanViewOffering(tx, p, o)) visible.push(o);
      return { items: visible.map((o) => offeringOut(o, { includeFunding: false })) };
    }),
  );

  r.get(
    "/lp/offerings/:slug",
    { schema: { params: z.object({ slug: z.string().max(100) }) } },
    async (req, reply) => {
      const out = await read(req, "lp:portal", async (tx, p) => {
        const [o] = await tx<OfferingRow[]>`SELECT * FROM offerings WHERE slug = ${req.params.slug}`;
        if (!o || !(await lpCanViewOffering(tx, p, o))) throw notFound();
        const [mine] = p.contactId
          ? await tx`SELECT id, amount_cents, type, status FROM commitments WHERE offering_id = ${o.id} AND contact_id = ${p.contactId} AND status = 'active' ORDER BY created_at DESC LIMIT 1`
          : [];
        return { offering: offeringOut(o, { includeFunding: true }), myCommitment: mine ?? null };
      });
      // Deal rooms behind login are never indexable (RAISE-01).
      return reply.header("x-robots-tag", "noindex, nofollow").send(out);
    },
  );

  r.post(
    "/lp/offerings/:id/soft-commit",
    { schema: { params: z.object({ id: z.uuid() }), body: z.object({ amountCents: cents }) } },
    async (req, reply) => {
      const out = await mutate(req, "lp:subscribe", async (tx, p, audit) => {
        const [o] = await tx<OfferingRow[]>`SELECT * FROM offerings WHERE id = ${req.params.id}`;
        if (!o || !(await lpCanViewOffering(tx, p, o))) throw notFound();
        if (o.status === "closed") throw conflict("This offering is closed");
        const amount = BigInt(req.body.amountCents);
        if (amount <= 0n) throw badRequest("Amount must be positive");
        // Limits are warnings only (RAISE-02 rule).
        const warnings: string[] = [];
        if (o.min_investment_cents !== null && amount < o.min_investment_cents)
          warnings.push("below_minimum_investment");
        if (o.soft_commit_limit_cents !== null) {
          const [s] = await tx<
            { total: bigint }[]
          >`SELECT coalesce(sum(amount_cents), 0)::bigint AS total FROM commitments
                                                   WHERE offering_id = ${o.id} AND type = 'soft' AND status = 'active' AND contact_id <> ${p.contactId!}`;
          if (s!.total + amount > o.soft_commit_limit_cents) warnings.push("over_soft_commit_limit");
        }
        const [k] = await tx<{ id: string }[]>`
          INSERT INTO commitments (organization_id, offering_id, contact_id, amount_cents, type)
          VALUES (${p.organizationId}, ${o.id}, ${p.contactId!}, ${amount.toString()}, 'soft')
          ON CONFLICT (offering_id, contact_id) WHERE type = 'soft' AND status = 'active'
          DO UPDATE SET amount_cents = EXCLUDED.amount_cents, updated_at = now()
          RETURNING id`;
        await tx`UPDATE offering_access SET stage = 'soft_committed' WHERE offering_id = ${o.id} AND contact_id = ${p.contactId!} AND stage IN ('approved', 'invited')`;
        await audit({
          action: "create",
          objectType: "commitment",
          objectId: k!.id,
          diffs: { type: "soft", amount_cents: amount },
        });
        return { commitmentId: k!.id, warnings };
      });
      return reply.status(201).send(out);
    },
  );
}

/** Unauthenticated public deal rooms: only published 506(c) offerings exist here (RAISE-01 AC). */
export async function publicRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    "/public/:orgSlug/offerings/:slug",
    {
      config: { rateLimit: { max: app.config.publicRateLimit * 6, timeWindow: "1 minute" } },
      schema: { params: z.object({ orgSlug: z.string().max(63), slug: z.string().max(100) }) },
    },
    async (req, reply) => {
      const [org] = await app.sql<
        { id: string; name: string }[]
      >`SELECT id, name FROM os_resolve_org(${req.params.orgSlug})`;
      if (!org) throw notFound();
      const o = await withTenant(app.sql, { orgId: org.id, userId: null }, async (tx) => {
        const [row] = await tx<OfferingRow[]>`
          SELECT * FROM offerings WHERE slug = ${req.params.slug} AND exemption = '506c' AND status = 'published'`;
        return row;
      });
      if (!o) throw notFound();
      return reply.send({ sponsor: org.name, offering: offeringOut(o, { includeFunding: false }) });
    },
  );
}
