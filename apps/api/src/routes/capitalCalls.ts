// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { one, type Tx } from "@os/db";
import { allocateCapitalCall } from "@os/finance";
import { badRequest, conflict, mutate, notFound, read } from "../lib/context";
import { appendLedger } from "../domain/ledger";
import { canAccessFund, type Principal } from "../policy/policy";

/** CAP-02 capital calls and CAP-03 manual funding. */

const cents = z.string().regex(/^\d{1,15}$/);

interface CallRow {
  id: string;
  fund_id: string;
  mode: "pct_of_unfunded" | "fixed_amount";
  pct: string | null;
  total_cents: bigint | null;
  due_date: string;
  status: "draft" | "active" | "closed";
  activated_quietly: boolean;
  activated_at: Date | null;
  created_at: Date;
}

async function loadCall(tx: Tx, p: Principal, id: string, lock = false) {
  const [c] = await tx<
    CallRow[]
  >`SELECT id, fund_id, mode, pct::text, total_cents, due_date::text, status, activated_quietly, activated_at, created_at
                                   FROM capital_calls WHERE id = ${id} ${lock ? tx`FOR UPDATE` : tx``}`;
  if (!c || !canAccessFund(p, c.fund_id)) throw notFound();
  return c;
}

async function callDetail(tx: Tx, c: CallRow) {
  const lines = await tx<
    {
      id: string;
      position_id: string;
      legal_name: string;
      amount_cents: bigint;
      paid_cents: bigint;
      status: string;
      unfunded_cents: bigint;
    }[]
  >`
    SELECT l.id, l.position_id, e.legal_name, l.amount_cents, l.paid_cents, l.status, p.unfunded_cents
    FROM capital_call_lines l JOIN positions p ON p.id = l.position_id JOIN investing_entities e ON e.id = p.entity_id
    WHERE l.capital_call_id = ${c.id} ORDER BY p.effective_date, p.id`;
  const total = lines.reduce((s, l) => s + l.amount_cents, 0n);
  const paid = lines.reduce((s, l) => s + l.paid_cents, 0n);
  return {
    id: c.id,
    fundId: c.fund_id,
    mode: c.mode,
    pct: c.pct,
    totalCents: total,
    paidCents: paid,
    dueDate: c.due_date,
    status: c.status,
    activatedQuietly: c.activated_quietly,
    lines: lines.map((l) => ({
      id: l.id,
      positionId: l.position_id,
      legalName: l.legal_name,
      amountCents: l.amount_cents,
      paidCents: l.paid_cents,
      status: l.status,
    })),
  };
}

async function queueNotices(tx: Tx, p: Principal, c: CallRow, onlyUnpaid: boolean, template: string) {
  // Notice recipients: owners/signers of each called entity who have an email. Emails carry a portal
  // link only, never amounts or bank details (COMM-01 Sec).
  const rows = await tx<{ line_id: string; email: string }[]>`
    SELECT DISTINCT l.id AS line_id, ct.email
    FROM capital_call_lines l JOIN positions p ON p.id = l.position_id
    JOIN contact_entity_roles r ON r.entity_id = p.entity_id AND r.role IN ('owner', 'signer')
    JOIN contacts ct ON ct.id = r.contact_id
    WHERE l.capital_call_id = ${c.id} AND ct.email IS NOT NULL AND l.amount_cents > 0
      ${onlyUnpaid ? tx`AND l.paid_cents < l.amount_cents` : tx``}`;
  const stamp =
    template === "capital_call_notice" ? "notice" : `reminder:${new Date().toISOString().slice(0, 10)}`;
  for (const r of rows) {
    await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
             VALUES (${p.organizationId}, ${r.email}, ${template}, ${tx.json({ capitalCallId: c.id, dueDate: c.due_date })},
                     ${`call:${c.id}:${r.line_id}:${r.email}:${stamp}`})
             ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
  }
  return rows.length;
}

export async function capitalCallRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/funds/:fundId/capital-calls", { schema: { params: z.object({ fundId: z.uuid() }) } }, async (req) =>
    read(req, "capital_call:read", async (tx, p) => {
      if (!canAccessFund(p, req.params.fundId)) throw notFound();
      const calls = await tx<
        CallRow[]
      >`SELECT id, fund_id, mode, pct::text, total_cents, due_date::text, status, activated_quietly, activated_at, created_at
                                        FROM capital_calls WHERE fund_id = ${req.params.fundId} ORDER BY created_at DESC`;
      return { items: await Promise.all(calls.map((c) => callDetail(tx, c))) };
    }),
  );

  r.post(
    "/funds/:fundId/capital-calls",
    {
      schema: {
        params: z.object({ fundId: z.uuid() }),
        body: z.discriminatedUnion("mode", [
          z.object({ mode: z.literal("fixed_amount"), totalCents: cents, dueDate: z.iso.date() }),
          z.object({
            mode: z.literal("pct_of_unfunded"),
            pct: z.string().regex(/^0(\.\d{1,8})?$|^1(\.0+)?$/),
            dueDate: z.iso.date(),
          }),
        ]),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "capital_call:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const positions = await tx<{ id: string; commitment_cents: bigint; unfunded_cents: bigint }[]>`
          SELECT id, commitment_cents, unfunded_cents FROM positions
          WHERE fund_id = ${req.params.fundId} AND unfunded_cents > 0 ORDER BY effective_date, id`;
        if (positions.length === 0) throw badRequest("No positions with unfunded commitments in this fund");
        const b = req.body;
        let lines;
        try {
          lines = allocateCapitalCall(
            positions.map((x) => ({
              id: x.id,
              commitmentCents: x.commitment_cents,
              unfundedCents: x.unfunded_cents,
            })),
            b.mode === "fixed_amount"
              ? { mode: "fixed_amount", totalCents: BigInt(b.totalCents) }
              : { mode: "pct_of_unfunded", pct: b.pct },
          );
        } catch (e) {
          throw badRequest((e as Error).message);
        }
        const total = lines.reduce((s, l) => s + l.amountCents, 0n);
        const [c] = await tx<{ id: string }[]>`
          INSERT INTO capital_calls (organization_id, fund_id, mode, pct, total_cents, due_date)
          VALUES (${p.organizationId}, ${req.params.fundId}, ${b.mode}, ${b.mode === "pct_of_unfunded" ? b.pct : null}, ${total.toString()}, ${b.dueDate})
          RETURNING id`;
        for (const l of lines) {
          await tx`INSERT INTO capital_call_lines (organization_id, capital_call_id, position_id, amount_cents)
                   VALUES (${p.organizationId}, ${c!.id}, ${l.positionId}, ${l.amountCents.toString()})`;
        }
        await audit({
          action: "create",
          objectType: "capital_call",
          objectId: c!.id,
          diffs: { ...b, total_cents: total, lines: lines.length },
        });
        return callDetail(tx, await loadCall(tx, p, c!.id));
      });
      return reply.status(201).send({ capitalCall: out });
    },
  );

  r.get("/capital-calls/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "capital_call:read", async (tx, p) => ({
      capitalCall: await callDetail(tx, await loadCall(tx, p, req.params.id)),
    })),
  );

  /** Amounts are editable only while the call is a draft (CAP-02). */
  r.patch(
    "/capital-calls/:id/lines/:lineId",
    {
      schema: {
        params: z.object({ id: z.uuid(), lineId: z.uuid() }),
        body: z.object({ amountCents: cents, reason: z.string().min(1).max(500) }),
      },
    },
    async (req) =>
      mutate(req, "capital_call:write", async (tx, p, audit) => {
        const c = await loadCall(tx, p, req.params.id, true);
        if (c.status !== "draft") throw conflict("Once activated, funding amounts can't be edited");
        const [line] = await tx<{ amount_cents: bigint; unfunded_cents: bigint }[]>`
          SELECT l.amount_cents, p.unfunded_cents FROM capital_call_lines l JOIN positions p ON p.id = l.position_id
          WHERE l.id = ${req.params.lineId} AND l.capital_call_id = ${c.id}`;
        if (!line) throw notFound();
        if (BigInt(req.body.amountCents) > line.unfunded_cents)
          throw badRequest("Amount exceeds the unfunded commitment");
        await tx`UPDATE capital_call_lines SET amount_cents = ${req.body.amountCents} WHERE id = ${req.params.lineId}`;
        await tx`UPDATE capital_calls SET total_cents = (SELECT sum(amount_cents) FROM capital_call_lines WHERE capital_call_id = ${c.id}) WHERE id = ${c.id}`;
        await audit({
          action: "update",
          objectType: "capital_call_line",
          objectId: req.params.lineId,
          diffs: {
            amount_cents: { from: line.amount_cents, to: req.body.amountCents },
            reason: req.body.reason,
          },
        });
        return { capitalCall: await callDetail(tx, c) };
      }),
  );

  r.post(
    "/capital-calls/:id/activate",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ quiet: z.boolean().default(false) }).default({ quiet: false }),
      },
    },
    async (req) =>
      mutate(req, "capital_call:activate", async (tx, p, audit) => {
        const c = await loadCall(tx, p, req.params.id, true);
        if (c.status !== "draft") throw conflict("Only a draft call can be activated");
        await tx`UPDATE capital_calls SET status = 'active', activated_at = now(), activated_quietly = ${req.body.quiet} WHERE id = ${c.id}`;
        const sent = req.body.quiet ? 0 : await queueNotices(tx, p, c, false, "capital_call_notice");
        await audit({
          action: "state_change",
          objectType: "capital_call",
          objectId: c.id,
          diffs: { status: { from: "draft", to: "active" }, quiet: req.body.quiet, notices: sent },
        });
        return { capitalCall: await callDetail(tx, await loadCall(tx, p, c.id)), noticesQueued: sent };
      }),
  );

  /** Reminders go only to unpaid lines (CAP-02 AC). */
  r.post("/capital-calls/:id/remind", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "capital_call:write", async (tx, p, audit) => {
      const c = await loadCall(tx, p, req.params.id);
      if (c.status !== "active") throw conflict("Reminders are only for active calls");
      const sent = await queueNotices(tx, p, c, true, "capital_call_reminder");
      await audit({
        action: "notify",
        objectType: "capital_call",
        objectId: c.id,
        diffs: { reminders: sent },
      });
      return { remindersQueued: sent };
    }),
  );

  /** Record a received payment against a call line (CAP-03 manual recording). */
  r.post(
    "/capital-calls/:id/lines/:lineId/payments",
    {
      schema: {
        params: z.object({ id: z.uuid(), lineId: z.uuid() }),
        body: z.object({
          amountCents: cents,
          date: z.iso.date(),
          method: z.enum(["wire", "ach", "check", "manual"]),
          reference: z.string().max(100).optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "funding:record", async (tx, p, audit) => {
        const c = await loadCall(tx, p, req.params.id, true);
        if (c.status !== "active") throw conflict("Payments can only be recorded on an active call");
        const [line] = await tx<
          { id: string; position_id: string; amount_cents: bigint; paid_cents: bigint }[]
        >`
          SELECT id, position_id, amount_cents, paid_cents FROM capital_call_lines WHERE id = ${req.params.lineId} AND capital_call_id = ${c.id} FOR UPDATE`;
        if (!line) throw notFound();
        const amount = BigInt(req.body.amountCents);
        if (amount <= 0n || line.paid_cents + amount > line.amount_cents)
          throw badRequest("Payment must be positive and not exceed the amount due");
        const paid = line.paid_cents + amount;
        await tx`UPDATE capital_call_lines SET paid_cents = ${paid.toString()}, status = ${paid === line.amount_cents ? "paid" : "partial"} WHERE id = ${line.id}`;
        const [payment] = await tx<{ id: string }[]>`
          INSERT INTO payments (organization_id, direction, method, amount_cents, provider_ref, status)
          VALUES (${p.organizationId}, 'inbound', ${req.body.method}, ${amount.toString()}, ${req.body.reference ?? null}, 'success') RETURNING id`;
        await appendLedger(tx, p, {
          positionId: line.position_id,
          kind: "contribution",
          date: req.body.date,
          amountCents: amount,
          method: req.body.method,
          sourceType: "capital_call_line",
          sourceId: line.id,
        });
        await audit({
          action: "create",
          objectType: "payment",
          objectId: payment!.id,
          diffs: { capital_call_line: line.id, amount_cents: amount, method: req.body.method },
        });
        return { capitalCall: await callDetail(tx, c) };
      }),
  );

  r.post("/capital-calls/:id/close", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "capital_call:write", async (tx, p, audit) => {
      const c = await loadCall(tx, p, req.params.id, true);
      if (c.status !== "active") throw conflict("Only an active call can be closed");
      await tx`UPDATE capital_calls SET status = 'closed' WHERE id = ${c.id}`;
      await audit({
        action: "state_change",
        objectType: "capital_call",
        objectId: c.id,
        diffs: { status: { from: "active", to: "closed" } },
      });
      return { ok: true };
    }),
  );

  /** A call can be deleted only if no funding has been received (CAP-02). */
  r.delete("/capital-calls/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "capital_call:write", async (tx, p, audit) => {
      const c = await loadCall(tx, p, req.params.id, true);
      const { paid } = one(
        await tx<
          { paid: bigint }[]
        >`SELECT coalesce(sum(paid_cents), 0)::bigint AS paid FROM capital_call_lines WHERE capital_call_id = ${c.id}`,
      );
      if (paid > 0n) throw conflict("This call has received funding and can't be deleted");
      await tx`DELETE FROM capital_calls WHERE id = ${c.id}`;
      await audit({
        action: "delete",
        objectType: "capital_call",
        objectId: c.id,
        diffs: { status: c.status },
      });
      return { ok: true };
    }),
  );
}
