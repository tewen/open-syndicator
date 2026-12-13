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
import type { BankVault } from "../integrations/bankVault";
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
}

async function loadDist(tx: Tx, p: Principal, id: string, lock = false): Promise<DistRow> {
  const [d] = await tx<DistRow[]>`
    SELECT id, fund_id, plan_id, distribution_date::text, total_cents, status, classification, created_by, confirmed_by, authorized_by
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
      payment_status: string | null;
    }[]
  >`
    SELECT l.id, l.position_id, l.participant, l.tier_id, l.kind, l.amount_cents, l.deduction_cents, l.net_cents, l.override_reason, l.payment_id,
           e.legal_name, pay.status AS payment_status
    FROM distribution_line_items l
    LEFT JOIN positions p ON p.id = l.position_id
    LEFT JOIN investing_entities e ON e.id = p.entity_id
    LEFT JOIN payments pay ON pay.id = l.payment_id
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
    })),
  };
}

const LEDGER_KIND: Record<string, "return_of_capital" | "pref_paid" | "profit" | null> = {
  return_of_capital: "return_of_capital",
  pref_paid: "pref_paid",
  profit: "profit",
  gp_promote: null,
  mgmt_fee: null,
};

export async function distributionRoutes(app: FastifyInstance, opts: { vault: BankVault }) {
  const r = app.withTypeProvider<ZodTypeProvider>();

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
        SELECT id, fund_id, plan_id, distribution_date::text, total_cents, status, classification, created_by, confirmed_by, authorized_by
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
            });
          }
          paidCount++;
        }
        const { unpaid } = one(
          await tx<
            { unpaid: number }[]
          >`SELECT count(*)::int AS unpaid FROM distribution_line_items WHERE distribution_id = ${d.id} AND payment_id IS NULL`,
        );
        const status = unpaid === 0 ? "completed" : "sending";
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

  // ---------------- Exports (DIST-03): step-up + audited, account numbers never persisted ----------------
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
        const rows = await tx<
          {
            line_id: string;
            net_cents: bigint;
            legal_name: string;
            provider_token: string;
            routing_number: string | null;
            account_type: string;
          }[]
        >`
          SELECT l.id AS line_id, l.net_cents, e.legal_name, b.provider_token, b.routing_number, b.account_type
          FROM distribution_line_items l
          JOIN positions pos ON pos.id = l.position_id
          JOIN investing_entities e ON e.id = pos.entity_id
          JOIN LATERAL (
            SELECT * FROM bank_account_refs b WHERE b.entity_id = e.id AND b.disabled_at IS NULL AND b.verified_at IS NOT NULL
              AND b.usable_after <= now() ORDER BY b.created_at DESC LIMIT 1
          ) b ON true
          WHERE l.distribution_id = ${d.id} AND l.payment_id IS NULL AND e.distribution_method = 'ach' AND l.net_cents > 0
          ORDER BY pos.effective_date, pos.id`;
        if (rows.length === 0)
          throw badRequest("No unpaid ACH lines with a verified bank account past its cooling period");
        const entries: EntryInput[] = [];
        for (const row of rows) {
          if (!row.routing_number) throw badRequest(`Missing routing number for ${row.legal_name}`);
          entries.push({
            transactionCode: row.account_type === "savings" ? 32 : 22,
            receivingDfiRouting: row.routing_number,
            dfiAccountNumber: await opts.vault.revealAccountNumber(row.provider_token),
            amountCents: row.net_cents,
            individualId: row.line_id.replace(/-/g, "").slice(0, 15),
            receiverName: row.legal_name,
          });
        }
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

  // ---------------- Bank account refs (tokenized; P1 provider linking) ----------------
  r.post(
    "/entities/:id/bank-accounts",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          provider: z.string().max(40),
          providerToken: z.string().max(200),
          last4: z.string().regex(/^\d{4}$/),
          routingNumber: z.string().regex(/^\d{9}$/),
          accountType: z.enum(["checking", "savings"]).default("checking"),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "bank:write", async (tx, p, audit) => {
        const [e] = await tx`SELECT id FROM investing_entities WHERE id = ${req.params.id}`;
        if (!e) throw notFound();
        await tx`UPDATE bank_account_refs SET disabled_at = now() WHERE entity_id = ${req.params.id} AND disabled_at IS NULL`;
        // A changed account can't be paid for 24 hours (PORT-03 cooling period).
        const [b] = await tx<{ id: string; usable_after: Date }[]>`
          INSERT INTO bank_account_refs (organization_id, entity_id, provider, provider_token, last4, routing_number, account_type, verified_at, usable_after)
          VALUES (${p.organizationId}, ${req.params.id}, ${req.body.provider}, ${req.body.providerToken}, ${req.body.last4}, ${req.body.routingNumber},
                  ${req.body.accountType}, now(), now() + interval '24 hours')
          RETURNING id, usable_after`;
        await audit({
          action: "create",
          objectType: "bank_account_ref",
          objectId: b!.id,
          diffs: { entity_id: req.params.id, last4: req.body.last4, bank_token: "set" },
        });
        return { id: b!.id, usableAfter: b!.usable_after };
      });
      return reply.status(201).send(out);
    },
  );
}
