// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Tx } from "@os/db";
import { badRequest, conflict, mutate, notFound, read } from "../lib/context";
import { camelRows } from "../lib/case";

/** COMM-01 investor updates: audience, scheduled send, CC/BCC, open/click tracking, unsubscribe. */

const audienceSchema = z
  .object({
    funds: z.array(z.uuid()).max(50).optional(),
    offerings: z.array(z.uuid()).max(50).optional(),
    tags: z.array(z.string().max(50)).max(50).optional(),
    statuses: z
      .array(z.enum(["lead", "prospect", "investor", "inactive"]))
      .max(4)
      .optional(),
  })
  .refine((a) => Object.values(a).some((v) => v && v.length), "Choose at least one audience filter");
type Audience = z.infer<typeof audienceSchema>;

const bodySchema = z.object({
  subject: z.string().min(1).max(200),
  bodyMarkdown: z.string().min(1).max(50_000),
  audience: audienceSchema,
  isMarketing: z.boolean().default(false),
  cc: z.array(z.email()).max(20).default([]),
  bcc: z.array(z.email()).max(20).default([]),
});

/** Contacts matching the audience. Filters combine with OR across kinds (any fund OR any tag …). */
async function resolveAudience(tx: Tx, a: Audience, isMarketing: boolean) {
  return tx<{ id: string; email: string }[]>`
    SELECT DISTINCT c.id, c.email FROM contacts c
    WHERE c.email IS NOT NULL
      ${isMarketing ? tx`AND NOT c.marketing_opt_out` : tx``}
      AND (
        false
        ${
          a.funds?.length
            ? tx`OR EXISTS (SELECT 1 FROM contact_entity_roles r JOIN positions p ON p.entity_id = r.entity_id
                                         WHERE r.contact_id = c.id AND p.fund_id = ANY(${a.funds}::uuid[]))`
            : tx``
        }
        ${a.offerings?.length ? tx`OR EXISTS (SELECT 1 FROM offering_access oa WHERE oa.contact_id = c.id AND oa.offering_id = ANY(${a.offerings}::uuid[]))` : tx``}
        ${a.tags?.length ? tx`OR c.tags && ${a.tags}::text[]` : tx``}
        ${a.statuses?.length ? tx`OR c.status = ANY(${a.statuses}::contact_status[])` : tx``}
      )
    ORDER BY c.email`;
}

interface CommRow {
  id: string;
  subject: string;
  body_markdown: string;
  audience_query: Audience;
  is_marketing: boolean;
  cc: string[];
  bcc: string[];
  scheduled_for: Date | null;
  sent_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
}

const commOut = (c: CommRow) => ({
  id: c.id,
  subject: c.subject,
  bodyMarkdown: c.body_markdown,
  audience: c.audience_query,
  isMarketing: c.is_marketing,
  cc: c.cc,
  bcc: c.bcc,
  scheduledFor: c.scheduled_for,
  sentAt: c.sent_at,
  cancelledAt: c.cancelled_at,
  status: c.cancelled_at
    ? "cancelled"
    : c.sent_at
      ? c.scheduled_for && c.scheduled_for > new Date()
        ? "scheduled"
        : "sent"
      : "draft",
  createdAt: c.created_at,
});

export async function communicationRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post("/communications", { schema: { body: bodySchema } }, async (req, reply) => {
    const out = await mutate(req, "communication:write", async (tx, p, audit) => {
      const b = req.body;
      const [c] = await tx<CommRow[]>`
        INSERT INTO communications (organization_id, subject, body_markdown, audience_query, is_marketing, cc, bcc, created_by)
        VALUES (${p.organizationId}, ${b.subject}, ${b.bodyMarkdown}, ${tx.json(b.audience as never)}, ${b.isMarketing}, ${b.cc}, ${b.bcc}, ${p.userId})
        RETURNING *`;
      await audit({
        action: "create",
        objectType: "communication",
        objectId: c!.id,
        diffs: { subject: b.subject, audience: b.audience, is_marketing: b.isMarketing },
      });
      return { communication: commOut(c!) };
    });
    return reply.status(201).send(out);
  });

  r.patch(
    "/communications/:id",
    { schema: { params: z.object({ id: z.uuid() }), body: bodySchema.partial() } },
    async (req) =>
      mutate(req, "communication:write", async (tx, _p, audit) => {
        const [c] = await tx<CommRow[]>`SELECT * FROM communications WHERE id = ${req.params.id} FOR UPDATE`;
        if (!c) throw notFound();
        if (c.sent_at) throw conflict("This update was already sent or scheduled");
        const b = req.body;
        const cols: Record<string, unknown> = {};
        if (b.subject !== undefined) cols.subject = b.subject;
        if (b.bodyMarkdown !== undefined) cols.body_markdown = b.bodyMarkdown;
        if (b.audience !== undefined) cols.audience_query = tx.json(b.audience as never);
        if (b.isMarketing !== undefined) cols.is_marketing = b.isMarketing;
        if (b.cc !== undefined) cols.cc = b.cc;
        if (b.bcc !== undefined) cols.bcc = b.bcc;
        if (!Object.keys(cols).length) return { communication: commOut(c) };
        const [u] = await tx<CommRow[]>`UPDATE communications SET ${tx(cols)} WHERE id = ${c.id} RETURNING *`;
        await audit({
          action: "update",
          objectType: "communication",
          objectId: c.id,
          diffs: { fields: Object.keys(cols) },
        });
        return { communication: commOut(u!) };
      }),
  );

  r.get("/communications", async (req) =>
    read(req, "communication:read", async (tx) => {
      const rows = await tx<(CommRow & { recipients: number; opened: number; clicked: number })[]>`
        SELECT c.*, count(r.id)::int AS recipients, count(r.opened_at)::int AS opened, count(r.clicked_at)::int AS clicked
        FROM communications c LEFT JOIN communication_recipients r ON r.communication_id = c.id
        GROUP BY c.id ORDER BY c.created_at DESC LIMIT 200`;
      return {
        items: rows.map((c) => ({
          ...commOut(c),
          stats: { recipients: c.recipients, opened: c.opened, clicked: c.clicked },
        })),
      };
    }),
  );

  r.get("/communications/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "communication:read", async (tx) => {
      const [c] = await tx<CommRow[]>`SELECT * FROM communications WHERE id = ${req.params.id}`;
      if (!c) throw notFound();
      const recipients = await tx`
        SELECT r.contact_id, ct.first_name, ct.last_name, ct.email, r.delivered_at, r.opened_at, r.open_count, r.clicked_at, r.click_count
        FROM communication_recipients r JOIN contacts ct ON ct.id = r.contact_id WHERE r.communication_id = ${c.id} ORDER BY ct.last_name, ct.first_name`;
      return { communication: commOut(c), recipients: camelRows(recipients) };
    }),
  );

  r.post(
    "/communications/:id/audience-preview",
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (req) =>
      read(req, "communication:read", async (tx) => {
        const [c] = await tx<CommRow[]>`SELECT * FROM communications WHERE id = ${req.params.id}`;
        if (!c) throw notFound();
        const list = await resolveAudience(tx, c.audience_query, c.is_marketing);
        return { count: list.length, sample: list.slice(0, 20).map((x) => x.email) };
      }),
  );

  /** Send now, or schedule (the outbox holds each email until scheduledFor). */
  r.post(
    "/communications/:id/send",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ scheduledFor: z.iso.datetime({ offset: true }).optional() }).default({}),
      },
    },
    async (req) =>
      mutate(req, "communication:write", async (tx, p, audit) => {
        const [c] = await tx<CommRow[]>`SELECT * FROM communications WHERE id = ${req.params.id} FOR UPDATE`;
        if (!c) throw notFound();
        if (c.sent_at || c.cancelled_at)
          throw conflict("This update was already sent, scheduled or cancelled");
        const when = req.body.scheduledFor ? new Date(req.body.scheduledFor) : new Date();
        if (when.getTime() > Date.now() + 90 * 86400_000) throw badRequest("Schedule within 90 days");
        const list = await resolveAudience(tx, c.audience_query, c.is_marketing);
        if (list.length === 0) throw badRequest("No recipients match this audience");
        let first = true;
        for (const ct of list) {
          const [rec] = await tx<{ tracking_token: string }[]>`
            INSERT INTO communication_recipients (organization_id, communication_id, contact_id)
            VALUES (${p.organizationId}, ${c.id}, ${ct.id}) RETURNING tracking_token`;
          // CC/BCC are copied once, on the first recipient's email, not on every message.
          await tx`INSERT INTO email_outbox (organization_id, to_email, cc, bcc, template, data_json, is_marketing, dedupe_key, send_after)
                   VALUES (${p.organizationId}, ${ct.email}, ${first ? c.cc : []}, ${first ? c.bcc : []}, 'investor_update',
                           ${tx.json({ subject: c.subject, communicationId: c.id, trackingToken: rec!.tracking_token, isMarketing: c.is_marketing })},
                           ${c.is_marketing}, ${`comm:${c.id}:${ct.id}`}, ${when})
                   ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
          first = false;
        }
        await tx`UPDATE communications SET sent_at = now(), scheduled_for = ${when} WHERE id = ${c.id}`;
        await audit({
          action: "state_change",
          objectType: "communication",
          objectId: c.id,
          diffs: { recipients: list.length, scheduled_for: when.toISOString() },
        });
        return { recipients: list.length, scheduledFor: when };
      }),
  );

  /** Cancel a scheduled update before it goes out: unsent emails are removed from the outbox. */
  r.post("/communications/:id/cancel", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "communication:write", async (tx, _p, audit) => {
      const [c] = await tx<CommRow[]>`SELECT * FROM communications WHERE id = ${req.params.id} FOR UPDATE`;
      if (!c) throw notFound();
      if (!c.sent_at || !c.scheduled_for || c.scheduled_for <= new Date() || c.cancelled_at)
        throw conflict("Only a scheduled update can be cancelled");
      const removed =
        await tx`DELETE FROM email_outbox WHERE dedupe_key LIKE ${`comm:${c.id}:%`} AND sent_at IS NULL RETURNING id`;
      await tx`UPDATE communications SET cancelled_at = now() WHERE id = ${c.id}`;
      await audit({
        action: "state_change",
        objectType: "communication",
        objectId: c.id,
        diffs: { cancelled: true, emails_removed: removed.length },
      });
      return { cancelled: true, emailsRemoved: removed.length };
    }),
  );

  // ---------------- LP ----------------
  r.get("/lp/updates", async (req) =>
    read(req, "lp:portal", async (tx, p) => {
      if (!p.contactId) return { items: [] };
      const rows = await tx<CommRow[]>`
        SELECT c.* FROM communications c JOIN communication_recipients r ON r.communication_id = c.id
        WHERE r.contact_id = ${p.contactId} AND c.cancelled_at IS NULL AND c.scheduled_for <= now()
        ORDER BY c.scheduled_for DESC LIMIT 200`;
      return { items: rows.map((c) => ({ id: c.id, subject: c.subject, sentAt: c.scheduled_for })) };
    }),
  );

  r.get("/lp/updates/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "lp:portal", async (tx, p, audit) => {
      const [c] = await tx<CommRow[]>`
        SELECT c.* FROM communications c JOIN communication_recipients r ON r.communication_id = c.id
        WHERE c.id = ${req.params.id} AND r.contact_id = ${p.contactId ?? null} AND c.cancelled_at IS NULL AND c.scheduled_for <= now()`;
      if (!c) throw notFound();
      // Viewing in the portal counts as an open.
      await tx`UPDATE communication_recipients SET opened_at = coalesce(opened_at, now()), open_count = open_count + 1
               WHERE communication_id = ${c.id} AND contact_id = ${p.contactId!}`;
      await audit({ action: "read", objectType: "communication", objectId: c.id, diffs: { viewed: true } });
      return { id: c.id, subject: c.subject, bodyMarkdown: c.body_markdown, sentAt: c.scheduled_for };
    }),
  );
}

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** Unauthenticated tracking and unsubscribe endpoints (token-scoped, rate limited). */
export async function trackingRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const limit = { rateLimit: { max: app.config.publicRateLimit * 12, timeWindow: "1 minute" } };
  const token = z.object({ token: z.uuid() });
  // The unsubscribe form and RFC 8058 one-click POST send a form body we don't need to read.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, _body, done) =>
    done(null, {}),
  );

  r.get("/t/o/:token", { config: limit, schema: { params: token } }, async (req, reply) => {
    await app.sql`SELECT os_track_open(${req.params.token})`;
    return reply.type("image/gif").header("cache-control", "no-store").send(GIF);
  });

  r.get("/t/c/:token", { config: limit, schema: { params: token } }, async (req, reply) => {
    const [row] = await app.sql<{ id: string | null }[]>`SELECT os_track_click(${req.params.token}) AS id`;
    // Only ever redirect into our own portal.
    const dest = row?.id ? `/portal/updates/${row.id}` : "/portal";
    return reply.redirect(new URL(dest, app.config.appOrigin).toString(), 302);
  });

  // GET shows a confirmation (mail scanners follow links); POST unsubscribes, which also serves
  // RFC 8058 one-click List-Unsubscribe-Post.
  r.get("/u/:token", { config: limit, schema: { params: token } }, async (req, reply) =>
    reply
      .type("text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
      .send(
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title>` +
          `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">` +
          `<h1>Unsubscribe from marketing email?</h1><p>You'll still receive notices about your investments, such as capital calls and tax documents.</p>` +
          `<form method="post"><button type="submit" style="font-size:1rem;padding:.75rem 1.25rem;min-height:44px">Unsubscribe</button></form></body></html>`,
      ),
  );

  r.post("/u/:token", { config: limit, schema: { params: token } }, async (req, reply) => {
    await app.sql`SELECT os_unsubscribe(${req.params.token})`;
    // Same response whether or not the token exists (no token oracle).
    return reply
      .type("text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'")
      .send(
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribed</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
          `<h1>You're unsubscribed</h1><p>You won't receive marketing email from this sponsor. Investment notices will still arrive.</p></body></html>`,
      );
  });
}
