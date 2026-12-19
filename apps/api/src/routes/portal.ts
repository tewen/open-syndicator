// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Tx } from "@os/db";
import { D, type CashFlow, computeOwnership, performance, xirr } from "@os/finance";
import { escapeCsvCell, formatCents } from "@os/nacha";
import { read } from "../lib/context";
import { lpEntityIds } from "./raise";

/** PORT-01 LP dashboard: holdings, metrics (spec §5.4), transactions and CSV export. */

interface Holding {
  positionId: string;
  fundId: string;
  fundName: string;
  className: string;
  entityId: string;
  entityName: string;
  units: string;
  commitmentCents: bigint;
  contributedCents: bigint;
  distributedCents: bigint;
  navCents: bigint | null;
  navAsOf: string | null;
  projectPct: string;
}

async function loadHoldings(tx: Tx, entityIds: string[]) {
  const positions = await tx<
    {
      id: string;
      fund_id: string;
      fund_name: string;
      class_id: string;
      class_name: string;
      entity_id: string;
      entity_name: string;
      units: string;
      commitment_cents: bigint;
      contributed_cents: bigint;
    }[]
  >`
    SELECT p.id, p.fund_id, f.name AS fund_name, p.class_id, c.name AS class_name, p.entity_id, e.legal_name AS entity_name,
           p.units::text, p.commitment_cents, p.contributed_cents
    FROM positions p JOIN funds f ON f.id = p.fund_id JOIN equity_classes c ON c.id = p.class_id JOIN investing_entities e ON e.id = p.entity_id
    WHERE p.entity_id = ANY(${entityIds}::uuid[]) ORDER BY p.effective_date, p.id`;
  const ledger = await tx<
    {
      position_id: string;
      kind: string;
      effective_date: string;
      amount_cents: bigint;
      source_type: string | null;
    }[]
  >`
    SELECT position_id, kind, effective_date::text, amount_cents, source_type FROM position_ledger_entries
    WHERE position_id = ANY(${positions.map((x) => x.id)}::uuid[]) ORDER BY effective_date, created_at`;
  return { positions, ledger };
}

/** NAV share for a position: latest fund NAV × project ownership (class pct × unit share). */
async function navShares(tx: Tx, fundIds: string[]) {
  const navs = await tx<{ fund_id: string; nav_cents: bigint; as_of: string }[]>`
    SELECT DISTINCT ON (fund_id) fund_id, nav_cents, as_of::text FROM fund_navs WHERE fund_id = ANY(${fundIds}::uuid[]) ORDER BY fund_id, as_of DESC`;
  const classes = await tx<{ id: string; fund_id: string; class_ownership_pct: string }[]>`
    SELECT id, fund_id, class_ownership_pct::text FROM equity_classes WHERE fund_id = ANY(${fundIds}::uuid[])`;
  // Ownership needs every position in the fund (class unit totals), not just this LP's.
  const all = await tx<{ id: string; class_id: string; units: string }[]>`
    SELECT id, class_id, units::text FROM positions WHERE fund_id = ANY(${fundIds}::uuid[])`;
  const own = new Map(
    computeOwnership(
      classes.map((c) => ({ id: c.id, classOwnershipPct: c.class_ownership_pct })),
      all.map((p) => ({ id: p.id, classId: p.class_id, units: p.units })),
    ).map((o) => [o.positionId, o.projectPct]),
  );
  return { nav: new Map(navs.map((n) => [n.fund_id, n])), own };
}

const DIST_KINDS = new Set(["return_of_capital", "pref_paid", "profit"]);

export async function portalRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/lp/dashboard", async (req) =>
    read(req, "lp:portal", async (tx, p) => {
      const entityIds = await lpEntityIds(tx, p);
      // A CPA delegate (lp:portal without lp:documents) sees no financials beyond tax documents.
      if (p.role === "lp_delegate") return { delegate: true, holdings: [], totals: null };
      const { positions, ledger } = await loadHoldings(tx, entityIds);
      const { nav, own } = await navShares(tx, [...new Set(positions.map((x) => x.fund_id))]);
      const flows: CashFlow[] = [];
      const holdings: Holding[] = positions.map((pos) => {
        const entries = ledger.filter((l) => l.position_id === pos.id);
        const distributed = entries
          .filter((l) => DIST_KINDS.has(l.kind))
          .reduce((s, l) => s + l.amount_cents, 0n);
        for (const l of entries) {
          if (l.kind === "contribution") flows.push({ date: l.effective_date, amount: -l.amount_cents });
          else if (DIST_KINDS.has(l.kind)) flows.push({ date: l.effective_date, amount: l.amount_cents });
        }
        const n = nav.get(pos.fund_id);
        const pct = own.get(pos.id) ?? new D(0);
        return {
          positionId: pos.id,
          fundId: pos.fund_id,
          fundName: pos.fund_name,
          className: pos.class_name,
          entityId: pos.entity_id,
          entityName: pos.entity_name,
          units: pos.units,
          commitmentCents: pos.commitment_cents,
          contributedCents: pos.contributed_cents,
          distributedCents: distributed,
          navCents: n
            ? BigInt(pct.times(n.nav_cents.toString()).toDecimalPlaces(0, D.ROUND_HALF_UP).toFixed(0))
            : null,
          navAsOf: n?.as_of ?? null,
          projectPct: pct.toDecimalPlaces(8).toFixed(8),
        };
      });
      const contributed = holdings.reduce((s, h) => s + h.contributedCents, 0n);
      const distributed = holdings.reduce((s, h) => s + h.distributedCents, 0n);
      const navTotal = holdings.reduce((s, h) => s + (h.navCents ?? 0n), 0n);
      const perf = performance({
        contributedCents: contributed,
        distributedCents: distributed,
        navCents: navTotal,
      });
      // IRR includes current NAV as a terminal value as of today.
      const today = new Date().toISOString().slice(0, 10);
      const irr = xirr(navTotal > 0n ? [...flows, { date: today, amount: navTotal }] : flows);
      const fmt = (v: InstanceType<typeof D> | null, dp: number) =>
        v === null ? null : v.toDecimalPlaces(dp).toFixed(dp);
      return {
        totals: {
          contributedCents: contributed,
          distributedCents: distributed,
          currentValueCents: navTotal,
          irr: fmt(irr, 6),
          equityMultiple: fmt(perf.equityMultiple, 4),
          dpi: fmt(perf.dpi, 4),
          rvpi: fmt(perf.rvpi, 4),
          tvpi: fmt(perf.tvpi, 4),
        },
        holdings,
      };
    }),
  );

  r.get(
    "/lp/transactions",
    { schema: { querystring: z.object({ format: z.enum(["json", "csv"]).default("json") }) } },
    async (req, reply) => {
      const rows = await read(req, "lp:portal", async (tx, p) => {
        if (p.role === "lp_delegate") return [];
        const entityIds = await lpEntityIds(tx, p);
        return tx<
          {
            date: string;
            kind: string;
            amount_cents: bigint;
            fund_name: string;
            entity_name: string;
            method: string | null;
          }[]
        >`
          SELECT l.effective_date::text AS date, l.kind, l.amount_cents, f.name AS fund_name, e.legal_name AS entity_name, l.method
          FROM position_ledger_entries l JOIN positions p ON p.id = l.position_id JOIN funds f ON f.id = p.fund_id
          JOIN investing_entities e ON e.id = p.entity_id
          WHERE p.entity_id = ANY(${entityIds}::uuid[]) AND l.kind <> 'commitment' ORDER BY l.effective_date DESC, l.created_at DESC`;
      });
      if (req.query.format === "csv") {
        const header = "date,type,fund,investing_entity,amount,method";
        const lines = rows.map((x) =>
          [x.date, x.kind, x.fund_name, x.entity_name, formatCents(x.amount_cents), x.method ?? ""]
            .map((c) => escapeCsvCell(String(c)))
            .join(","),
        );
        return reply
          .type("text/csv")
          .header("content-disposition", 'attachment; filename="transactions.csv"')
          .header("cache-control", "no-store")
          .send([header, ...lines].join("\r\n") + "\r\n");
      }
      return {
        items: rows.map((x) => ({
          date: x.date,
          type: x.kind,
          fundName: x.fund_name,
          entityName: x.entity_name,
          amountCents: x.amount_cents,
          method: x.method,
        })),
      };
    },
  );
}
