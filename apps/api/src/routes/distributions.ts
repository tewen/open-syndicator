// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { one, type Tx } from "@os/db";
import { runWaterfall, type WaterfallTier } from "@os/finance";
import {
  buildNachaFile,
  buildPaymentRegisterCsv,
  buildPositivePayCsv,
  validateNachaFile,
  type EntryInput,
} from "@os/nacha";
import { HttpError, badRequest, conflict, mutate, notFound, read } from "../lib/context";
import { appendLedger, loadLedgers } from "../domain/ledger";
import { canAccessFund, type Principal } from "../policy/policy";
import {
  type ReversibleEntry,
  markPaymentsReturned,
  notifyAdminsOfReturn,
  paymentReturnBody,
  reverseLedgerEntry,
} from "../domain/paymentReturns";
import { distributionBankDetails, eraseWhenPaid, revealForExport } from "./bankDetails";
import { type NachaSettings, nachaSettingsSchema } from "./settings";
import { camelRows } from "../lib/case";

/** DIST-01 waterfall plans, DIST-02 distribution runs, DIST-03 payments and exports. */

const cents = z.string().regex(/^\d{1,15}$/);
const rate = z.string().regex(/^\d{1,4}(\.\d{1,8})?$/);

export const tierSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
  type: z.enum([
    "return_of_capital",
    "preferred_return",
    "catch_up",
    "split",
    "irr_hurdle",
    "multiple_hurdle",
    "pro_rata",
    "mgmt_fee",
    "custom",
  ]),
  classes: z.array(z.uuid()).min(1),
  gpShare: rate.optional(),
  rate: rate.optional(),
  compounding: z.enum(["none", "monthly", "quarterly", "annual"]).optional(),
  compoundingAnchor: z.enum(["anniversary", "calendar"]).optional(),
  dayCount: z.enum(["act365", "act360", "30_360", "actact"]).optional(),
  startDate: z.iso.date().optional(),
  allocationMode: z.enum(["individual", "pro_rata"]).optional(),
  weightBy: z.enum(["contributed", "units"]).optional(),
  targetGpShare: rate.optional(),
  feeCents: cents.optional(),
  feeFromDate: z.iso.date().optional(),
  capCents: cents.optional(),
  classSplit: z.record(z.uuid(), rate).optional(),
});
type TierJson = z.infer<typeof tierSchema>;

/**
 * Allocation mode for new plans when a tier leaves it out: return of capital and preferred return go
 * to each investor up to their own need ("individual"); every other tier splits pro rata. The mode is
 * stored on the tier, so plans saved before this default keep the engine's pro-rata behavior.
 */
export function withDefaultAllocation(t: TierJson): TierJson {
  if (t.allocationMode) return t;
  const individual = t.type === "return_of_capital" || t.type === "preferred_return";
  return { ...t, allocationMode: individual ? "individual" : "pro_rata" };
}

function toEngineTier(t: TierJson): WaterfallTier {
  return {
    ...t,
    feeCents: t.feeCents !== undefined ? BigInt(t.feeCents) : undefined,
    capCents: t.capCents !== undefined ? BigInt(t.capCents) : undefined,
  } as WaterfallTier;
}

interface DistRow {
  id: string;
  fund_id: string;
  plan_id: string;
  distribution_date: string;
  total_cents: bigint;
  status: string;
  classification: string;
  created_by: string | null;
  confirmed_by: string | null;
  authorized_by: string | null;
  bank_details_requested_at: Date | null;
}

async function loadDist(tx: Tx, p: Principal, id: string, lock = false): Promise<DistRow> {
  const [d] = await tx<DistRow[]>`
    SELECT id, fund_id, plan_id, distribution_date::text, total_cents, status, classification, created_by, confirmed_by, authorized_by,
           bank_details_requested_at
    FROM distributions WHERE id = ${id} ${lock ? tx`FOR UPDATE` : tx``}`;
  if (!d || !canAccessFund(p, d.fund_id)) throw notFound();
  return d;
}

async function distDetail(tx: Tx, d: DistRow) {
  const lines = await tx<
    {
      id: string;
      position_id: string | null;
      participant: string;
      tier_id: string;
      kind: string;
      amount_cents: bigint;
      deduction_cents: bigint;
      net_cents: bigint;
      override_reason: string | null;
      payment_id: string | null;
      legal_name: string | null;
      entity_id: string | null;
      payment_status: string | null;
      payment_method: string | null;
      failure_code: string | null;
      failure_reason: string | null;
      failed_on: string | null;
    }[]
  >`
    SELECT l.id, l.position_id, l.participant, l.tier_id, l.kind, l.amount_cents, l.deduction_cents, l.net_cents, l.override_reason, l.payment_id,
           e.legal_name, e.id AS entity_id, pay.status AS payment_status, pay.method AS payment_method,
           pay.failure_code, pay.failure_reason, pay.failed_on::text
    FROM distribution_line_items l
    LEFT JOIN positions p ON p.id = l.position_id
    LEFT JOIN investing_entities e ON e.id = p.entity_id
    -- A returned payment is detached from its line so the line can be paid again; until it is, show it.
    LEFT JOIN payments pay ON pay.id = coalesce(l.payment_id, (
      SELECT x.id FROM payments x WHERE x.distribution_line_item_id = l.id AND x.status = 'error'
      ORDER BY x.created_at DESC, x.id DESC LIMIT 1))
    WHERE l.distribution_id = ${d.id} ORDER BY l.tier_id, p.effective_date NULLS LAST, l.participant`;
  const byTier: Record<string, { lpCents: bigint; gpCents: bigint }> = {};
  for (const l of lines) {
    const t = (byTier[l.tier_id] ??= { lpCents: 0n, gpCents: 0n });
    if (l.participant === "gp") t.gpCents += l.amount_cents;
    else t.lpCents += l.amount_cents;
  }
  return {
    id: d.id,
    fundId: d.fund_id,
    planId: d.plan_id,
    date: d.distribution_date,
    totalCents: d.total_cents,
    status: d.status,
    classification: d.classification,
    bankDetailsRequestedAt: d.bank_details_requested_at,
    linesTotalCents: lines.reduce((s, l) => s + l.amount_cents, 0n),
    byTier,
    lines: lines.map((l) => ({
      id: l.id,
      positionId: l.position_id,
      participant: l.participant,
      legalName: l.participant === "gp" ? "Sponsor (GP)" : l.legal_name,
      tierId: l.tier_id,
      kind: l.kind,
      amountCents: l.amount_cents,
      deductionCents: l.deduction_cents,
      netCents: l.net_cents,
      overrideReason: l.override_reason,
      paymentStatus: l.payment_status,
      paymentMethod: l.payment_method,
      returnCode: l.failure_code,
      failureReason: l.failure_reason,
      returnedOn: l.failed_on,
      entityId: l.entity_id,
    })),
    /** Per investor: who still needs to confirm bank details for an ACH payment (DIST-03). */
    bankDetails: await distributionBankDetails(tx, d.id),
  };
}

const LEDGER_KIND: Record<string, "return_of_capital" | "pref_paid" | "profit" | null> = {
  return_of_capital: "return_of_capital",
  pref_paid: "pref_paid",
  profit: "profit",
  gp_promote: null,
  mgmt_fee: null,
};

export async function distributionRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const cipher = app.config.cipher;

  // ---------------- Waterfall plans (DIST-01) ----------------
  r.get(
    "/funds/:fundId/waterfall-plans",
    { schema: { params: z.object({ fundId: z.uuid() }) } },
    async (req) =>
      read(req, "waterfall:read", async (tx, p) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const rows =
          await tx`SELECT id, version, name, tiers_json AS tiers, used_at, created_at FROM waterfall_plans
                            WHERE fund_id = ${req.params.fundId} ORDER BY version DESC`;
        return { items: camelRows(rows) };
      }),
  );

  /** Saving always creates a new version; used versions are immutable (DB trigger enforces it too). */
  r.post(
    "/funds/:fundId/waterfall-plans",
    {
      schema: {
        params: z.object({ fundId: z.uuid() }),
        body: z.object({ name: z.string().min(1).max(100), tiers: z.array(tierSchema).min(1).max(20) }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "waterfall:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const classIds = new Set(
          (
            await tx<{ id: string }[]>`SELECT id FROM equity_classes WHERE fund_id = ${req.params.fundId}`
          ).map((c) => c.id),
        );
        const ids = new Set<string>();
        for (const t of req.body.tiers) {
          if (ids.has(t.id)) throw badRequest(`Duplicate tier id ${t.id}`);
          ids.add(t.id);
          for (const c of [...t.classes, ...Object.keys(t.classSplit ?? {})])
            if (!classIds.has(c)) throw badRequest(`Unknown class ${c} in tier ${t.id}`);
        }
        const tiers = req.body.tiers.map(withDefaultAllocation);
        const { next } = one(
          await tx<{ next: number }[]>`
          SELECT coalesce(max(version), 0) + 1 AS next FROM waterfall_plans WHERE fund_id = ${req.params.fundId}`,
        );
        const [plan] = await tx<{ id: string; version: number }[]>`
          INSERT INTO waterfall_plans (organization_id, fund_id, version, name, tiers_json, created_by)
          VALUES (${p.organizationId}, ${req.params.fundId}, ${next}, ${req.body.name}, ${tx.json(tiers as never)}, ${p.userId})
          RETURNING id, version`;
        await audit({
          action: "create",
          objectType: "waterfall_plan",
          objectId: plan!.id,
          diffs: { version: next, tiers },
        });
        return plan;
      });
      return reply.status(201).send({ plan: out });
    },
  );

  // ---------------- Distribution runs (DIST-02) ----------------
  r.post(
    "/funds/:fundId/distributions",
    {
      schema: {
        params: z.object({ fundId: z.uuid() }),
        body: z.object({
          planId: z.uuid(),
          date: z.iso.date(),
          amountCents: z.union([cents, z.literal("clear_hurdles")]),
          classification: z.enum(["operating", "capital_event", "other"]).default("operating"),
          priorGpProfitCents: cents.optional(),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "distribution:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const [plan] = await tx<{ id: string; tiers_json: TierJson[] }[]>`
          SELECT id, tiers_json FROM waterfall_plans WHERE id = ${req.body.planId} AND fund_id = ${req.params.fundId}`;
        if (!plan) throw notFound();
        const positions = await tx<{ id: string; class_id: string; effective_date: string; units: string }[]>`
          SELECT id, class_id, effective_date::text, units::text FROM positions WHERE fund_id = ${req.params.fundId}`;
        if (positions.length === 0) throw badRequest("This fund has no positions");
        const ledgers = await loadLedgers(
          tx,
          positions.map((x) => x.id),
          req.body.date,
        );
        // GP promote from earlier distributions and imported history, so a catch-up tier doesn't
        // pay the GP twice.
        const { prior } = one(
          await tx<{ prior: bigint }[]>`
          SELECT (
            (SELECT coalesce(sum(l.amount_cents), 0) FROM distribution_line_items l
             JOIN distributions d ON d.id = l.distribution_id
             WHERE d.fund_id = ${req.params.fundId} AND d.status NOT IN ('draft', 'cancelled')
               AND d.distribution_date <= ${req.body.date} AND l.kind = 'gp_promote')
            + (SELECT coalesce(sum(h.amount_cents), 0) FROM gp_promote_history h
               WHERE h.fund_id = ${req.params.fundId} AND h.effective_date <= ${req.body.date})
          )::bigint AS prior`,
        );
        let result;
        try {
          result = runWaterfall({
            tiers: plan.tiers_json.map(toEngineTier),
            positions: positions.map((x) => ({
              id: x.id,
              classId: x.class_id,
              effectiveDate: x.effective_date,
              units: x.units,
              ledger: ledgers.get(x.id)!,
            })),
            date: req.body.date,
            amount: req.body.amountCents === "clear_hurdles" ? "clear_hurdles" : BigInt(req.body.amountCents),
            priorGpProfitCents:
              req.body.priorGpProfitCents !== undefined ? BigInt(req.body.priorGpProfitCents) : prior,
          });
        } catch (e) {
          throw badRequest(`Waterfall error: ${(e as Error).message}`);
        }
        if (result.unallocatedCents > 0n) {
          throw badRequest(
            `The plan leaves ${result.unallocatedCents} cents unallocated. Add a final split or pro-rata tier.`,
          );
        }
        const [d] = await tx<{ id: string }[]>`
          INSERT INTO distributions (organization_id, fund_id, plan_id, distribution_date, total_cents, classification, created_by)
          VALUES (${p.organizationId}, ${req.params.fundId}, ${plan.id}, ${req.body.date}, ${result.totalCents.toString()}, ${req.body.classification}, ${p.userId})
          RETURNING id`;
        for (const l of result.lines) {
          if (l.cents === 0n) continue;
          await tx`INSERT INTO distribution_line_items (organization_id, distribution_id, position_id, participant, tier_id, kind, amount_cents)
                   VALUES (${p.organizationId}, ${d!.id}, ${l.participant === "gp" ? null : l.participant}, ${l.participant}, ${l.tierId}, ${l.kind}, ${l.cents.toString()})`;
        }
        await audit({
          action: "create",
          objectType: "distribution",
          objectId: d!.id,
          diffs: { plan_id: plan.id, total_cents: result.totalCents, date: req.body.date },
        });
        return distDetail(tx, await loadDist(tx, p, d!.id));
      });
      return reply.status(201).send({ distribution: out });
    },
  );

  r.get("/funds/:fundId/distributions", { schema: { params: z.object({ fundId: z.uuid() }) } }, async (req) =>
    read(req, "distribution:read", async (tx, p) => {
      if (!canAccessFund(p, req.params.fundId)) throw notFound();
      const rows = await tx<DistRow[]>`
        SELECT id, fund_id, plan_id, distribution_date::text, total_cents, status, classification, created_by, confirmed_by, authorized_by,
               bank_details_requested_at
        FROM distributions WHERE fund_id = ${req.params.fundId} ORDER BY distribution_date DESC, created_at DESC LIMIT 200`;
      const items = [];
      for (const d of rows) items.push(await distDetail(tx, d));
      return { items };
    }),
  );

  r.get("/distributions/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "distribution:read", async (tx, p) => ({
      distribution: await distDetail(tx, await loadDist(tx, p, req.params.id)),
    })),
  );

  /** Manual override in draft, logged with a reason. The total follows the lines so they always reconcile. */
  r.patch(
    "/distributions/:id/lines/:lineId",
    {
      schema: {
        params: z.object({ id: z.uuid(), lineId: z.uuid() }),
        body: z.object({
          amountCents: cents.optional(),
          deductionCents: cents.optional(),
          reason: z.string().min(3).max(500),
        }),
      },
    },
    async (req) =>
      mutate(req, "distribution:write", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id, true);
        if (d.status !== "draft")
          throw conflict("Lines can only be changed while the distribution is a draft");
        const [line] = await tx<{ amount_cents: bigint; deduction_cents: bigint }[]>`
          SELECT amount_cents, deduction_cents FROM distribution_line_items WHERE id = ${req.params.lineId} AND distribution_id = ${d.id}`;
        if (!line) throw notFound();
        const amount = req.body.amountCents ?? line.amount_cents.toString();
        const deduction = req.body.deductionCents ?? line.deduction_cents.toString();
        if (BigInt(deduction) > BigInt(amount)) throw badRequest("Deduction exceeds the gross amount");
        await tx`UPDATE distribution_line_items SET amount_cents = ${amount}, deduction_cents = ${deduction}, override_reason = ${req.body.reason}
                 WHERE id = ${req.params.lineId}`;
        await tx`UPDATE distributions SET total_cents = (SELECT sum(amount_cents) FROM distribution_line_items WHERE distribution_id = ${d.id}) WHERE id = ${d.id}`;
        await audit({
          action: "update",
          objectType: "distribution_line_item",
          objectId: req.params.lineId,
          diffs: {
            amount_cents: { from: line.amount_cents, to: amount },
            deduction_cents: { from: line.deduction_cents, to: deduction },
            reason: req.body.reason,
          },
        });
        return { distribution: await distDetail(tx, await loadDist(tx, p, d.id)) };
      }),
  );

  r.post("/distributions/:id/confirm", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "distribution:write", async (tx, p, audit) => {
      const d = await loadDist(tx, p, req.params.id, true);
      if (d.status !== "draft") throw conflict("Only a draft can be confirmed");
      const { sum } = one(
        await tx<
          { sum: bigint }[]
        >`SELECT coalesce(sum(amount_cents), 0)::bigint AS sum FROM distribution_line_items WHERE distribution_id = ${d.id}`,
      );
      // DIST-02 AC: line items sum to the distribution total to the cent.
      if (sum !== d.total_cents) throw conflict("Line items don't sum to the distribution total");
      await tx`UPDATE distributions SET status = 'confirmed', confirmed_by = ${p.userId}, confirmed_at = now() WHERE id = ${d.id}`;
      // The plan version is now used, so it becomes immutable.
      await tx`UPDATE waterfall_plans SET used_at = now() WHERE id = ${d.plan_id} AND used_at IS NULL`;
      await audit({
        action: "state_change",
        objectType: "distribution",
        objectId: d.id,
        diffs: { status: { from: "draft", to: "confirmed" } },
      });
      return { distribution: await distDetail(tx, await loadDist(tx, p, d.id)) };
    }),
  );

  /** Authorization needs step-up, and with dual control a second gp_admin (DIST-02 AC). */
  r.post(
    "/distributions/:id/authorize",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ note: z.string().max(500).optional() }).default({}),
      },
    },
    async (req) =>
      mutate(req, "distribution:authorize", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id, true);
        if (d.status !== "confirmed") throw conflict("Only a confirmed distribution can be authorized");
        const [org] = await tx<
          { dual_control_distributions: boolean }[]
        >`SELECT dual_control_distributions FROM organizations WHERE id = ${p.organizationId}`;
        if (org!.dual_control_distributions && (d.confirmed_by === p.userId || d.created_by === p.userId)) {
          throw new HttpError(
            403,
            "dual_control_required",
            "A different admin must authorize this distribution",
          );
        }
        await tx`UPDATE distributions SET status = 'authorized', authorized_by = ${p.userId}, authorized_at = now(),
                 authorization_note = ${req.body.note ?? null} WHERE id = ${d.id}`;
        await audit({
          action: "state_change",
          objectType: "distribution",
          objectId: d.id,
          diffs: { status: { from: "confirmed", to: "authorized" } },
        });
        return { distribution: await distDetail(tx, await loadDist(tx, p, d.id)) };
      }),
  );

  /**
   * Record payment of LP lines (manual "mark paid", wire, check, or after a NACHA file is sent).
   * Writes the investor ledger entries so the next waterfall run sees this distribution.
   */
  r.post(
    "/distributions/:id/mark-paid",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          lineIds: z.array(z.uuid()).optional(),
          method: z.enum(["ach", "check", "wire", "manual"]),
          checkNumbers: z.record(z.uuid(), z.string().max(20)).optional(),
          status: z.enum(["success", "mailed", "manual", "pending"]).default("success"),
        }),
      },
    },
    async (req) =>
      mutate(req, "distribution:write", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id, true);
        if (!["authorized", "sending", "partially_failed"].includes(d.status))
          throw conflict("Authorize the distribution before paying it");
        const lines = await tx<
          {
            id: string;
            position_id: string | null;
            participant: string;
            kind: string;
            net_cents: bigint;
            amount_cents: bigint;
            legal_name: string | null;
          }[]
        >`
          SELECT l.id, l.position_id, l.participant, l.kind, l.net_cents, l.amount_cents, e.legal_name
          FROM distribution_line_items l LEFT JOIN positions p ON p.id = l.position_id LEFT JOIN investing_entities e ON e.id = p.entity_id
          WHERE l.distribution_id = ${d.id} AND l.payment_id IS NULL
            ${req.body.lineIds ? tx`AND l.id = ANY(${req.body.lineIds}::uuid[])` : tx``}`;
        let paidCount = 0;
        for (const l of lines) {
          const [pay] = await tx<{ id: string }[]>`
            INSERT INTO payments (organization_id, direction, method, amount_cents, status, distribution_line_item_id, payee_name, check_number, paid_at)
            VALUES (${p.organizationId}, 'outbound', ${req.body.method}, ${l.net_cents.toString()}, ${req.body.status}, ${l.id},
                    ${l.legal_name ?? "Sponsor (GP)"}, ${req.body.checkNumbers?.[l.id] ?? null}, now())
            RETURNING id`;
          await tx`UPDATE distribution_line_items SET payment_id = ${pay!.id} WHERE id = ${l.id}`;
          const kind = LEDGER_KIND[l.kind];
          if (l.position_id && kind) {
            await appendLedger(tx, p, {
              positionId: l.position_id,
              kind,
              date: d.distribution_date,
              amountCents: l.amount_cents,
              method: req.body.method,
              sourceType: "distribution_line_item",
              sourceId: l.id,
              paymentId: pay!.id,
            });
          }
          paidCount++;
        }
        // The account numbers were only needed to send these payments.
        await eraseWhenPaid(tx, d.id);
        const { unpaid, returned } = one(
          await tx<{ unpaid: number; returned: number }[]>`
            SELECT count(*)::int AS unpaid,
                   count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments x
                     WHERE x.distribution_line_item_id = l.id AND x.status = 'error'))::int AS returned
            FROM distribution_line_items l WHERE distribution_id = ${d.id} AND payment_id IS NULL`,
        );
        const status = unpaid === 0 ? "completed" : returned > 0 ? "partially_failed" : "sending";
        await tx`UPDATE distributions SET status = ${status} WHERE id = ${d.id}`;
        await audit({
          action: "state_change",
          objectType: "distribution",
          objectId: d.id,
          diffs: { paid_lines: paidCount, method: req.body.method, status: { from: d.status, to: status } },
        });
        return { distribution: await distDetail(tx, await loadDist(tx, p, d.id)) };
      }),
  );

  /**
   * The bank returned (or rejected) an investor's ACH payment (DIST-03 AC). An export has one ACH
   * entry per investor, so this covers all of the investor's lines paid by ACH. The ledger entries
   * are reversed, the lines become payable again, and the bank details are asked for afresh, since the
   * account number was erased when the payment was recorded.
   */
  r.post(
    "/distributions/:id/entities/:entityId/payment-return",
    { schema: { params: z.object({ id: z.uuid(), entityId: z.uuid() }), body: paymentReturnBody } },
    async (req) =>
      mutate(req, "distribution:write", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id, true);
        const paid = await tx<{ payment_id: string; line_id: string; amount_cents: bigint }[]>`
          SELECT pay.id AS payment_id, l.id AS line_id, pay.amount_cents
          FROM distribution_line_items l JOIN positions pos ON pos.id = l.position_id
          JOIN payments pay ON pay.id = l.payment_id
          WHERE l.distribution_id = ${d.id} AND pos.entity_id = ${req.params.entityId}
            AND pay.method = 'ach' AND pay.status <> 'error' AND pay.amount_cents > 0`;
        if (paid.length === 0) throw conflict("This investor has no ACH payment to return");
        const lineIds = paid.map((x) => x.line_id);
        const entries = await tx<ReversibleEntry[]>`
          SELECT id, position_id, kind, amount_cents FROM position_ledger_entries l
          WHERE source_type = 'distribution_line_item' AND source_id = ANY(${lineIds}::uuid[]) AND reverses_entry_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM position_ledger_entries x WHERE x.reverses_entry_id = l.id)`;
        await markPaymentsReturned(
          tx,
          paid.map((x) => x.payment_id),
          req.body,
        );
        for (const e of entries) await reverseLedgerEntry(tx, p, e, req.body);
        await tx`UPDATE distribution_line_items SET payment_id = NULL WHERE id = ANY(${lineIds}::uuid[])`;
        await tx`UPDATE distribution_bank_confirmations SET superseded_at = now(), account_enc = NULL,
                   erased_at = coalesce(erased_at, now())
                 WHERE distribution_id = ${d.id} AND entity_id = ${req.params.entityId} AND superseded_at IS NULL`;
        await tx`UPDATE distributions SET status = 'partially_failed' WHERE id = ${d.id}`;
        await notifyAdminsOfReturn(tx, p, { kind: "distribution", id: d.id });
        await audit({
          action: "payment_returned",
          objectType: "distribution",
          objectId: d.id,
          diffs: {
            entity_id: req.params.entityId,
            amount_cents: paid.reduce((s, x) => s + x.amount_cents, 0n),
            lines: paid.length,
            return_code: req.body.returnCode,
            reason: req.body.reason,
            returned_on: req.body.returnedOn,
            status: { from: d.status, to: "partially_failed" },
          },
        });
        return { distribution: await distDetail(tx, await loadDist(tx, p, d.id)) };
      }),
  );

  // ---------------- Exports (DIST-03): step-up + audited; account numbers decrypted only here ----------------
  r.post(
    "/distributions/:id/exports/nacha",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        // Originator fields default to the organization's saved NACHA settings.
        body: nachaSettingsSchema
          .partial()
          .extend({ effectiveEntryDate: z.iso.date(), secCode: z.enum(["PPD", "CCD"]).optional() }),
      },
    },
    async (req, reply) => {
      const file = await mutate(req, "payment:export", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id);
        if (!["authorized", "sending", "partially_failed"].includes(d.status))
          throw conflict("Authorize the distribution before exporting payments");
        const rows = await revealForExport(tx, cipher, p.organizationId, d.id);
        if (rows.length === 0)
          throw badRequest("No unpaid ACH lines have confirmed bank details past their 24-hour hold");
        const entries: EntryInput[] = rows.map((row) => ({
          transactionCode: row.accountType === "savings" ? 32 : 22,
          receivingDfiRouting: row.routingNumber,
          dfiAccountNumber: row.accountNumber,
          amountCents: row.netCents,
          // The random tail of the entity id, so returns can be matched to the investor.
          individualId: row.entityId.replace(/-/g, "").slice(-15),
          receiverName: row.legalName,
        }));
        const [org] = await tx<{ nacha_settings_json: Partial<NachaSettings> }[]>`
          SELECT nacha_settings_json FROM organizations WHERE id = ${p.organizationId}`;
        const merged = nachaSettingsSchema.safeParse({ ...org?.nacha_settings_json, ...req.body });
        if (!merged.success)
          throw new HttpError(
            400,
            "nacha_settings_missing",
            "Save NACHA settings for your organization, or include them in the request",
          );
        const b = merged.data;
        const now = new Date();
        const text = buildNachaFile({
          header: {
            immediateDestination: b.immediateDestination,
            immediateDestinationName: b.immediateDestinationName,
            immediateOrigin: b.immediateOrigin,
            immediateOriginName: b.immediateOriginName,
            fileCreationDate: now.toISOString().slice(0, 10),
            fileCreationTime: now.toISOString().slice(11, 16),
          },
          batches: [
            {
              serviceClassCode: 220,
              secCode: b.secCode,
              companyName: b.companyName,
              companyIdentification: b.companyIdentification,
              companyEntryDescription: "DISTRIB",
              effectiveEntryDate: req.body.effectiveEntryDate,
              originatingDfiId: b.originatingDfiId,
              entries,
            },
          ],
        });
        const v = validateNachaFile(text);
        if (!v.ok) throw new HttpError(500, "nacha_invalid", v.errors.join("; "));
        await audit({
          action: "export",
          objectType: "distribution",
          objectId: d.id,
          diffs: { export: "nacha", entries: entries.length },
        });
        return text;
      });
      return reply
        .type("text/plain")
        .header("content-disposition", `attachment; filename="distribution-${req.params.id}.ach"`)
        .header("cache-control", "no-store")
        .send(file);
    },
  );

  r.post(
    "/distributions/:id/exports/positive-pay",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ issuingAccountNumber: z.string().min(4).max(17) }),
      },
    },
    async (req, reply) => {
      const csv = await mutate(req, "payment:export", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id);
        const checks = await tx<
          { check_number: string; amount_cents: bigint; payee_name: string; paid_at: Date }[]
        >`
          SELECT pay.check_number, pay.amount_cents, pay.payee_name, pay.paid_at FROM payments pay
          JOIN distribution_line_items l ON l.id = pay.distribution_line_item_id
          WHERE l.distribution_id = ${d.id} AND pay.method = 'check' AND pay.check_number IS NOT NULL ORDER BY pay.check_number`;
        await audit({
          action: "export",
          objectType: "distribution",
          objectId: d.id,
          diffs: { export: "positive_pay", checks: checks.length },
        });
        return buildPositivePayCsv(
          checks.map((c) => ({
            accountNumber: req.body.issuingAccountNumber,
            checkNumber: c.check_number,
            issueDate: c.paid_at.toISOString().slice(0, 10),
            amountCents: c.amount_cents,
            payeeName: c.payee_name,
          })),
        );
      });
      return reply
        .type("text/csv")
        .header("content-disposition", 'attachment; filename="positive-pay.csv"')
        .header("cache-control", "no-store")
        .send(csv);
    },
  );

  r.post(
    "/distributions/:id/exports/register",
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (req, reply) => {
      const csv = await mutate(req, "report:export", async (tx, p, audit) => {
        const d = await loadDist(tx, p, req.params.id);
        const rows = await tx<
          {
            id: string;
            payee_name: string;
            method: "ach" | "check" | "wire" | "manual";
            amount_cents: bigint;
            status: "pending" | "success" | "mailed" | "error" | "manual";
            provider_ref: string | null;
            created_at: Date;
          }[]
        >`
        SELECT pay.id, pay.payee_name, pay.method, pay.amount_cents, pay.status, pay.provider_ref, pay.created_at FROM payments pay
        JOIN distribution_line_items l ON l.id = pay.distribution_line_item_id WHERE l.distribution_id = ${d.id} ORDER BY pay.created_at`;
        await audit({
          action: "export",
          objectType: "distribution",
          objectId: d.id,
          diffs: { export: "payment_register", rows: rows.length },
        });
        return buildPaymentRegisterCsv(
          rows.map((x) => ({
            id: x.id,
            payeeName: x.payee_name,
            method: x.method,
            amountCents: x.amount_cents,
            status: x.status,
            providerRef: x.provider_ref,
            date: x.created_at.toISOString().slice(0, 10),
          })),
        );
      });
      return reply
        .type("text/csv")
        .header("content-disposition", 'attachment; filename="payment-register.csv"')
        .header("cache-control", "no-store")
        .send(csv);
    },
  );
}
