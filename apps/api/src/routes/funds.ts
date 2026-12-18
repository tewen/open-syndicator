// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { D, computeOwnership, displayPct, storePct, sum } from "@os/finance";
import { mutate, notFound, read } from "../lib/context";
import { canAccessFund } from "../policy/policy";
import { camelRow, camelRows } from "../lib/case";

/** Funds, equity classes and the cap table (CAP-01). */

const pct = z.string().regex(/^(0(\.\d{1,8})?|1(\.0{1,8})?)$/, "fraction between 0 and 1, up to 8 decimals");
const cents = z.string().regex(/^\d{1,15}$/, "integer cents");

export async function fundRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/funds", async (req) =>
    read(req, "fund:read", async (tx, p) => {
      const rows =
        await tx`SELECT id, name, structure, currency, close_date, created_at FROM funds ORDER BY created_at`;
      return { items: camelRows(rows.filter((f) => canAccessFund(p, f.id as string))) };
    }),
  );

  r.post(
    "/funds",
    {
      schema: {
        body: z.object({
          name: z.string().min(1).max(200),
          structure: z.enum(["syndication", "fund", "spv", "fund_of_funds"]).default("syndication"),
          currency: z.string().length(3).default("USD"),
          closeDate: z.iso.date().nullish(),
        }),
      },
    },
    async (req, reply) => {
      const fund = await mutate(req, "fund:write", async (tx, p, audit) => {
        const cols = {
          organization_id: p.organizationId,
          name: req.body.name,
          structure: req.body.structure,
          currency: req.body.currency,
          close_date: req.body.closeDate ?? null,
        };
        const [f] =
          await tx`INSERT INTO funds ${tx(cols)} RETURNING id, name, structure, currency, close_date, created_at`;
        await audit({ action: "create", objectType: "fund", objectId: f!.id as string, diffs: cols });
        return f;
      });
      return reply.status(201).send({ fund: camelRow(fund!) });
    },
  );

  r.post(
    "/funds/:fundId/classes",
    {
      schema: {
        params: z.object({ fundId: z.uuid() }),
        body: z.object({
          name: z.string().min(1).max(100),
          unitPriceCents: cents,
          classOwnershipPct: pct,
          prefRate: pct.nullish(),
          priority: z.number().int().min(0).max(100).default(0),
        }),
      },
    },
    async (req, reply) => {
      const cls = await mutate(req, "fund:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const [f] = await tx`SELECT id FROM funds WHERE id = ${req.params.fundId}`;
        if (!f) throw notFound();
        const cols = {
          organization_id: p.organizationId,
          fund_id: req.params.fundId,
          name: req.body.name,
          unit_price_cents: req.body.unitPriceCents,
          class_ownership_pct: req.body.classOwnershipPct,
          pref_rate: req.body.prefRate ?? null,
          priority: req.body.priority,
        };
        const [c] =
          await tx`INSERT INTO equity_classes ${tx(cols)} RETURNING id, name, unit_price_cents, class_ownership_pct::text, pref_rate::text, priority`;
        await audit({ action: "create", objectType: "equity_class", objectId: c!.id as string, diffs: cols });
        return c;
      });
      return reply.status(201).send({ class: camelRow(cls!) });
    },
  );

  /** Fund NAV marks drive LP current value, RVPI and TVPI (spec §5.4). One mark per date; re-posting replaces it. */
  r.get("/funds/:fundId/navs", { schema: { params: z.object({ fundId: z.uuid() }) } }, async (req) =>
    read(req, "fund:read", async (tx, p) => {
      if (!canAccessFund(p, req.params.fundId)) throw notFound();
      const rows = await tx<{ as_of: string; nav_cents: bigint }[]>`
        SELECT as_of::text, nav_cents FROM fund_navs WHERE fund_id = ${req.params.fundId} ORDER BY as_of DESC`;
      return { items: rows.map((n) => ({ asOf: n.as_of, navCents: n.nav_cents })) };
    }),
  );

  r.post(
    "/funds/:fundId/navs",
    {
      schema: {
        params: z.object({ fundId: z.uuid() }),
        body: z.object({ asOf: z.iso.date(), navCents: cents }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "fund:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.params.fundId)) throw notFound();
        const [f] = await tx`SELECT 1 FROM funds WHERE id = ${req.params.fundId}`;
        if (!f) throw notFound();
        const [prev] = await tx<
          { nav_cents: bigint }[]
        >`SELECT nav_cents FROM fund_navs WHERE fund_id = ${req.params.fundId} AND as_of = ${req.body.asOf}`;
        await tx`INSERT INTO fund_navs (organization_id, fund_id, as_of, nav_cents)
                 VALUES (${p.organizationId}, ${req.params.fundId}, ${req.body.asOf}, ${req.body.navCents})
                 ON CONFLICT (fund_id, as_of) DO UPDATE SET nav_cents = EXCLUDED.nav_cents`;
        await audit({
          action: prev ? "update" : "create",
          objectType: "fund_nav",
          objectId: req.params.fundId,
          diffs: {
            as_of: req.body.asOf,
            nav_cents: prev ? { from: prev.nav_cents, to: req.body.navCents } : req.body.navCents,
          },
        });
        return { asOf: req.body.asOf, navCents: req.body.navCents };
      });
      return reply.status(201).send(out);
    },
  );

  /** Cap table with ownership math from @os/finance (spec §5.3). */
  r.get("/funds/:fundId/cap-table", { schema: { params: z.object({ fundId: z.uuid() }) } }, async (req) =>
    read(req, "captable:read", async (tx, p) => {
      if (!canAccessFund(p, req.params.fundId)) throw notFound();
      const [fund] = await tx`SELECT id, name FROM funds WHERE id = ${req.params.fundId}`;
      if (!fund) throw notFound();
      const classes = await tx<
        { id: string; name: string; class_ownership_pct: string; unit_price_cents: bigint }[]
      >`
        SELECT id, name, class_ownership_pct::text, unit_price_cents FROM equity_classes WHERE fund_id = ${fund.id} ORDER BY priority, name`;
      const positions = await tx<
        {
          id: string;
          class_id: string;
          entity_id: string;
          legal_name: string;
          units: string;
          commitment_cents: bigint;
          contributed_cents: bigint;
          unfunded_cents: bigint;
          effective_date: string;
        }[]
      >`
        SELECT p.id, p.class_id, p.entity_id, e.legal_name, p.units::text, p.commitment_cents, p.contributed_cents,
               p.unfunded_cents, p.effective_date::text
        FROM positions p JOIN investing_entities e ON e.id = p.entity_id
        WHERE p.fund_id = ${fund.id} ORDER BY p.effective_date, p.id`;
      const own = new Map(
        computeOwnership(
          classes.map((c) => ({ id: c.id, classOwnershipPct: c.class_ownership_pct })),
          positions.map((x) => ({ id: x.id, classId: x.class_id, units: x.units })),
        ).map((o) => [o.positionId, o]),
      );
      const classPctTotal = sum(classes.map((c) => new D(c.class_ownership_pct)));
      return {
        fund,
        classes: classes.map((c) => ({
          id: c.id,
          name: c.name,
          classOwnershipPct: c.class_ownership_pct,
          unitPriceCents: c.unit_price_cents,
        })),
        positions: positions.map((x) => ({
          id: x.id,
          classId: x.class_id,
          entityId: x.entity_id,
          legalName: x.legal_name,
          units: x.units,
          commitmentCents: x.commitment_cents,
          contributedCents: x.contributed_cents,
          unfundedCents: x.unfunded_cents,
          effectiveDate: x.effective_date,
          classShare: storePct(own.get(x.id)!.classShare),
          projectPct: storePct(own.get(x.id)!.projectPct),
          projectPctDisplay: displayPct(own.get(x.id)!.projectPct),
        })),
        totals: {
          commitmentCents: positions.reduce((s, x) => s + x.commitment_cents, 0n),
          contributedCents: positions.reduce((s, x) => s + x.contributed_cents, 0n),
          unfundedCents: positions.reduce((s, x) => s + x.unfunded_cents, 0n),
        },
        // CAP-01 AC: class ownership must sum to exactly 100%.
        reconciles: classPctTotal.equals(1),
      };
    }),
  );
}
