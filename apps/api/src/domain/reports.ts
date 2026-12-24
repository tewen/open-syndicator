// SPDX-License-Identifier: AGPL-3.0-only
import { strToU8, zipSync } from "fflate";
import type { Tx } from "@os/db";
import { computeOwnership } from "@os/finance";
import { escapeCsvCell, formatCents } from "@os/nacha";
import type { FieldCipher } from "../crypto/fieldEncryption";
import { maskTaxId } from "../crypto/fieldEncryption";
import type { ObjectStore } from "../integrations/storage";
import { buildXlsx, type Cell } from "../lib/xlsx";

/**
 * RPT-01 reports. Each report can count its rows cheaply, so the route can decide between an
 * inline download and a background job (over 5,000 rows).
 */
export const INLINE_ROW_LIMIT = 5000;

export const REPORT_KINDS = [
  "cap_table",
  "commitments",
  "contributions",
  "distributions",
  "investor_list",
  "tax_package",
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface ReportParams {
  fundId?: string;
  from?: string;
  to?: string;
  taxYear?: number;
  includeTaxIds?: boolean;
  /** Fund scope of the requesting user; null means all funds. */
  allowedFunds: string[] | null;
}

export interface ReportOutput {
  filename: string;
  contentType: string;
  body: Uint8Array;
  rows: number;
}

interface Table {
  header: string[];
  /** Cells; bigint money values are formatted as dollars. */
  rows: (string | number | bigint | null)[][];
  /** Column indexes holding cents (bigint) to format as dollars. */
  money: number[];
}

const fundFilter = (tx: Tx, col: string, p: ReportParams) =>
  tx`${p.fundId ? tx`AND ${tx(col.split(".")[0]!)}.${tx(col.split(".")[1]!)} = ${p.fundId}` : tx``}
     ${p.allowedFunds ? tx`AND ${tx(col.split(".")[0]!)}.${tx(col.split(".")[1]!)} = ANY(${p.allowedFunds}::uuid[])` : tx``}`;

const dateFilter = (tx: Tx, col: string, p: ReportParams) =>
  tx`${p.from ? tx`AND ${tx(col.split(".")[0]!)}.${tx(col.split(".")[1]!)} >= ${p.from}` : tx``}
     ${p.to ? tx`AND ${tx(col.split(".")[0]!)}.${tx(col.split(".")[1]!)} <= ${p.to}` : tx``}`;

const LEDGER_DIST = ["return_of_capital", "pref_paid", "profit"];

export async function countReport(tx: Tx, kind: ReportKind, p: ReportParams): Promise<number> {
  switch (kind) {
    case "cap_table":
      return (
        await tx<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM positions p WHERE true ${fundFilter(tx, "p.fund_id", p)}`
      )[0]!.n;
    case "commitments":
      return (
        await tx<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM commitments c JOIN offerings o ON o.id = c.offering_id WHERE true ${fundFilter(tx, "o.fund_id", p)}`
      )[0]!.n;
    case "contributions":
    case "distributions": {
      const kinds = kind === "contributions" ? ["contribution"] : LEDGER_DIST;
      return (
        await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM position_ledger_entries l JOIN positions p ON p.id = l.position_id
          WHERE l.kind = ANY(${kinds}::ledger_kind[]) ${fundFilter(tx, "p.fund_id", p)} ${dateFilter(tx, "l.effective_date", p)}`
      )[0]!.n;
    }
    case "investor_list":
      return (await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM investing_entities`)[0]!.n;
    case "tax_package":
      return (
        await tx<
          { n: number }[]
        >`SELECT count(DISTINCT p.entity_id)::int AS n FROM positions p WHERE true ${fundFilter(tx, "p.fund_id", p)}`
      )[0]!.n;
  }
}

async function table(tx: Tx, kind: Exclude<ReportKind, "tax_package">, p: ReportParams): Promise<Table> {
  switch (kind) {
    case "cap_table": {
      const rows = await tx<
        {
          id: string;
          fund: string;
          fund_id: string;
          class: string;
          class_id: string;
          class_pct: string;
          entity: string;
          units: string;
          commitment_cents: bigint;
          contributed_cents: bigint;
          unfunded_cents: bigint;
          effective_date: string;
        }[]
      >`
        SELECT p.id, f.name AS fund, f.id AS fund_id, c.name AS class, c.id AS class_id, c.class_ownership_pct::text AS class_pct,
               e.legal_name AS entity, p.units::text, p.commitment_cents, p.contributed_cents, p.unfunded_cents, p.effective_date::text
        FROM positions p JOIN funds f ON f.id = p.fund_id JOIN equity_classes c ON c.id = p.class_id JOIN investing_entities e ON e.id = p.entity_id
        WHERE true ${fundFilter(tx, "p.fund_id", p)}
        ORDER BY f.name, c.name, p.effective_date, p.id`;
      // Ownership is computed per fund over all of that fund's positions.
      const pct = new Map<string, string>();
      for (const fundId of new Set(rows.map((r) => r.fund_id))) {
        const inFund = rows.filter((r) => r.fund_id === fundId);
        const classes = [
          ...new Map(
            inFund.map((r) => [r.class_id, { id: r.class_id, classOwnershipPct: r.class_pct }]),
          ).values(),
        ];
        for (const o of computeOwnership(
          classes,
          inFund.map((r) => ({ id: r.id, classId: r.class_id, units: r.units })),
        ))
          pct.set(o.positionId, o.projectPct.times(100).toDecimalPlaces(4).toFixed(4));
      }
      return {
        header: [
          "Fund",
          "Class",
          "Investing entity",
          "Units",
          "Commitment",
          "Contributed",
          "Unfunded",
          "Ownership %",
          "Effective date",
        ],
        rows: rows.map((r) => [
          r.fund,
          r.class,
          r.entity,
          r.units,
          r.commitment_cents,
          r.contributed_cents,
          r.unfunded_cents,
          pct.get(r.id) ?? "",
          r.effective_date,
        ]),
        money: [4, 5, 6],
      };
    }
    case "commitments": {
      const rows = await tx<
        {
          fund: string;
          offering: string;
          contact: string;
          email: string | null;
          entity: string | null;
          amount_cents: bigint;
          type: string;
          status: string;
          created_at: Date;
        }[]
      >`
        SELECT f.name AS fund, o.name AS offering, ct.first_name || ' ' || ct.last_name AS contact, ct.email, e.legal_name AS entity,
               c.amount_cents, c.type::text, c.status::text, c.created_at
        FROM commitments c JOIN offerings o ON o.id = c.offering_id JOIN funds f ON f.id = o.fund_id JOIN contacts ct ON ct.id = c.contact_id
        LEFT JOIN investing_entities e ON e.id = c.entity_id
        WHERE true ${fundFilter(tx, "o.fund_id", p)} ORDER BY f.name, o.name, c.created_at`;
      return {
        header: [
          "Fund",
          "Offering",
          "Contact",
          "Email",
          "Investing entity",
          "Amount",
          "Type",
          "Status",
          "Date",
        ],
        rows: rows.map((r) => [
          r.fund,
          r.offering,
          r.contact,
          r.email,
          r.entity,
          r.amount_cents,
          r.type,
          r.status,
          r.created_at.toISOString().slice(0, 10),
        ]),
        money: [5],
      };
    }
    case "contributions":
    case "distributions": {
      const kinds = kind === "contributions" ? ["contribution"] : LEDGER_DIST;
      const rows = await tx<
        {
          date: string;
          fund: string;
          class: string;
          entity: string;
          kind: string;
          amount_cents: bigint;
          method: string | null;
          memo: string | null;
        }[]
      >`
        SELECT l.effective_date::text AS date, f.name AS fund, c.name AS class, e.legal_name AS entity, l.kind::text, l.amount_cents, l.method, l.memo
        FROM position_ledger_entries l JOIN positions p ON p.id = l.position_id JOIN funds f ON f.id = p.fund_id
        JOIN equity_classes c ON c.id = p.class_id JOIN investing_entities e ON e.id = p.entity_id
        WHERE l.kind = ANY(${kinds}::ledger_kind[]) ${fundFilter(tx, "p.fund_id", p)} ${dateFilter(tx, "l.effective_date", p)}
        ORDER BY l.effective_date, f.name, e.legal_name`;
      return {
        header: ["Date", "Fund", "Class", "Investing entity", "Type", "Amount", "Method", "Memo"],
        rows: rows.map((r) => [r.date, r.fund, r.class, r.entity, r.kind, r.amount_cents, r.method, r.memo]),
        money: [5],
      };
    }
    case "investor_list": {
      const rows = await tx<
        {
          entity: string;
          type: string;
          tax_id_last4: string | null;
          accreditation: string;
          contacts: string | null;
          emails: string | null;
          committed_cents: bigint | null;
        }[]
      >`
        SELECT e.legal_name AS entity, e.type::text, e.tax_id_last4, e.accreditation_status::text AS accreditation,
               string_agg(DISTINCT ct.first_name || ' ' || ct.last_name, '; ') AS contacts,
               string_agg(DISTINCT ct.email, '; ') AS emails,
               (SELECT sum(p.commitment_cents) FROM positions p WHERE p.entity_id = e.id ${fundFilter(tx, "p.fund_id", p)})::bigint AS committed_cents
        FROM investing_entities e
        LEFT JOIN contact_entity_roles r ON r.entity_id = e.id AND r.role IN ('owner', 'signer')
        LEFT JOIN contacts ct ON ct.id = r.contact_id
        GROUP BY e.id ORDER BY e.legal_name`;
      return {
        header: [
          "Investing entity",
          "Type",
          "Tax ID",
          "Accreditation",
          "Contacts",
          "Emails",
          "Total committed",
        ],
        rows: rows.map((r) => [
          r.entity,
          r.type,
          r.tax_id_last4 ? maskTaxId(r.tax_id_last4) : "",
          r.accreditation,
          r.contacts,
          r.emails,
          r.committed_cents ?? 0n,
        ]),
        money: [6],
      };
    }
  }
}

const cell = (v: string | number | bigint | null, money: boolean): Cell =>
  v === null ? null : typeof v === "bigint" ? (money ? Number(formatCents(v)) : v.toString()) : v;

function toCsv(t: Table): Uint8Array {
  const lines = [
    t.header.map(escapeCsvCell),
    ...t.rows.map((r) =>
      r.map((v, i) => {
        if (v === null) return "";
        // Amounts skip the formula guard, which would turn a negative one into text.
        if (typeof v === "bigint" && t.money.includes(i)) return formatCents(v);
        return escapeCsvCell(String(v));
      }),
    ),
  ];
  return strToU8(lines.map((r) => r.join(",")).join("\r\n") + "\r\n");
}

function toXlsx(name: string, t: Table): Uint8Array {
  return buildXlsx(
    name,
    t.header,
    t.rows.map((r) => r.map((v, i) => cell(v, t.money.includes(i)))),
  );
}

/**
 * CPA-ready tax package for one fund and tax year: a ZIP with an investor summary (contributions
 * and distributions in the year by type, capital at year end), the year's activity, and the
 * published K-1s. Full tax IDs only when the caller is allowed and asked for them.
 */
async function taxPackage(
  tx: Tx,
  p: ReportParams,
  deps: { cipher: FieldCipher; store: ObjectStore; orgId: string },
): Promise<ReportOutput> {
  if (!p.fundId || !p.taxYear) throw new Error("tax_package needs fundId and taxYear");
  const from = `${p.taxYear}-01-01`;
  const to = `${p.taxYear}-12-31`;
  const [fund] = await tx<{ name: string }[]>`SELECT name FROM funds WHERE id = ${p.fundId}`;
  const ents = await tx<
    {
      entity_id: string;
      entity: string;
      type: string;
      tax_id_enc: Buffer | null;
      tax_id_last4: string | null;
      address_json: Record<string, string>;
      contributed_total: bigint;
      contrib_y: bigint;
      roc_y: bigint;
      pref_y: bigint;
      profit_y: bigint;
      roc_total: bigint;
    }[]
  >`
    SELECT e.id AS entity_id, e.legal_name AS entity, e.type::text, e.tax_id_enc, e.tax_id_last4, e.address_json,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'contribution' AND l.effective_date <= ${to}), 0)::bigint AS contributed_total,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'contribution' AND l.effective_date BETWEEN ${from} AND ${to}), 0)::bigint AS contrib_y,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'return_of_capital' AND l.effective_date BETWEEN ${from} AND ${to}), 0)::bigint AS roc_y,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'pref_paid' AND l.effective_date BETWEEN ${from} AND ${to}), 0)::bigint AS pref_y,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'profit' AND l.effective_date BETWEEN ${from} AND ${to}), 0)::bigint AS profit_y,
      coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'return_of_capital' AND l.effective_date <= ${to}), 0)::bigint AS roc_total
    FROM positions p JOIN investing_entities e ON e.id = p.entity_id
    LEFT JOIN position_ledger_entries l ON l.position_id = p.id
    WHERE p.fund_id = ${p.fundId} AND p.effective_date <= ${to}
    GROUP BY e.id ORDER BY e.legal_name`;
  // Commitments summed separately: the ledger join above repeats each position once per entry.
  const commitments = new Map(
    (
      await tx<{ entity_id: string; c: bigint }[]>`
      SELECT entity_id, sum(commitment_cents)::bigint AS c FROM positions WHERE fund_id = ${p.fundId} AND effective_date <= ${to} GROUP BY entity_id`
    ).map((r) => [r.entity_id, r.c]),
  );
  const summary: Table = {
    header: [
      "Investing entity",
      "Entity type",
      "Tax ID",
      "Address",
      "Commitment",
      `Contributed ${p.taxYear}`,
      `Return of capital ${p.taxYear}`,
      `Preferred return ${p.taxYear}`,
      `Profit ${p.taxYear}`,
      "Net contributed capital at year end",
    ],
    rows: [],
    money: [4, 5, 6, 7, 8, 9],
  };
  for (const e of ents) {
    const tin =
      p.includeTaxIds && e.tax_id_enc
        ? await deps.cipher.decrypt(e.tax_id_enc, deps.orgId)
        : e.tax_id_last4
          ? maskTaxId(e.tax_id_last4)
          : "";
    const addr = ["line1", "line2", "city", "state", "postalCode", "country"]
      .map((k) => e.address_json?.[k])
      .filter(Boolean)
      .join(", ");
    summary.rows.push([
      e.entity,
      e.type,
      tin,
      addr,
      commitments.get(e.entity_id) ?? 0n,
      e.contrib_y,
      e.roc_y,
      e.pref_y,
      e.profit_y,
      e.contributed_total - e.roc_total,
    ]);
  }
  const activity = await table(tx, "contributions", { ...p, from, to });
  const dists = await table(tx, "distributions", { ...p, from, to });
  const files: Record<string, Uint8Array> = {
    "investor-summary.csv": toCsv(summary),
    "investor-summary.xlsx": toXlsx("Investors", summary),
    "contributions.csv": toCsv(activity),
    "distributions.csv": toCsv(dists),
    "README.txt": strToU8(
      `Tax package: ${fund?.name ?? ""}, tax year ${p.taxYear}\r\nGenerated ${new Date().toISOString()}\r\n` +
        `Amounts are in US dollars. Tax IDs are ${p.includeTaxIds ? "included in full; handle this file as sensitive" : "masked"}.\r\n` +
        `Figures come from the investor ledger and should be reconciled with the fund's books.\r\n`,
    ),
  };
  const k1s = await tx<{ storage_key: string; entity: string }[]>`
    SELECT d.storage_key, e.legal_name AS entity FROM documents d JOIN investing_entities e ON e.id = d.scope_id
    WHERE d.category = 'k1' AND d.scope = 'entity' AND d.fund_id = ${p.fundId} AND d.tax_year = ${p.taxYear}
      AND d.published_at IS NOT NULL AND d.superseded_by IS NULL`;
  const used = new Set<string>();
  for (const k of k1s) {
    let base = `k1/${k.entity.replace(/[^A-Za-z0-9 ._-]/g, "").trim() || "investor"}`;
    while (used.has(base)) base += "_";
    used.add(base);
    files[`${base}.pdf`] = await deps.store.get(k.storage_key);
  }
  const safeFund = (fund?.name ?? "fund").replace(/[^A-Za-z0-9-]+/g, "-");
  return {
    filename: `tax-package-${safeFund}-${p.taxYear}.zip`,
    contentType: "application/zip",
    body: zipSync(files),
    rows: summary.rows.length,
  };
}

export async function runReport(
  tx: Tx,
  kind: ReportKind,
  format: "csv" | "xlsx",
  p: ReportParams,
  deps: { cipher: FieldCipher; store: ObjectStore; orgId: string },
): Promise<ReportOutput> {
  if (kind === "tax_package") return taxPackage(tx, p, deps);
  const t = await table(tx, kind, p);
  const stamp = new Date().toISOString().slice(0, 10);
  return format === "xlsx"
    ? {
        filename: `${kind}-${stamp}.xlsx`,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        body: toXlsx(kind, t),
        rows: t.rows.length,
      }
    : {
        filename: `${kind}-${stamp}.csv`,
        contentType: "text/csv; charset=utf-8",
        body: toCsv(t),
        rows: t.rows.length,
      };
}
