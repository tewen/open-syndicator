// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { Tx } from "@os/db";
import { read } from "../lib/context";
import { type Action, type Principal, can, canSeeDocCategory, roleAllows } from "../policy/policy";

/**
 * GP dashboard (QUESTIONS.md #38): totals across the funds the user can see, what needs attention,
 * and recent activity. Each section is checked against the policy matrix on its own and left out
 * (null) when the user can't read it, so a narrow role still gets the rest of the dashboard. Fund
 * scopes apply to every section, including activity. Each section is one aggregate query.
 */

type Tone = "danger" | "warning" | "info";

export type AttentionKind =
  | "capital_call_overdue"
  | "capital_call_open"
  | "capital_call_draft"
  | "distribution_payments_failed"
  | "distribution_to_authorize"
  | "distribution_to_confirm"
  | "distribution_to_pay"
  | "subscriptions_to_countersign"
  | "k1_failed"
  | "k1_review"
  | "documents_scan_failed"
  | "documents_to_review";

/** Areas the attention list was checked for; the web uses this to say "all clear" honestly. */
export type AttentionArea = "capital_calls" | "distributions" | "subscriptions" | "k1" | "documents";

export interface AttentionItem {
  kind: AttentionKind;
  /** Stable key for the item. */
  key: string;
  tone: Tone;
  /** Web path that resolves the item. */
  href: string;
  objectId: string | null;
  fundId: string | null;
  fundName: string | null;
  /** Offering name, for subscriptions. */
  label: string | null;
  /** Due date, distribution date or tax year start, as YYYY-MM-DD. */
  date: string | null;
  amountCents: bigint | null;
  count: number | null;
  taxYear: number | null;
  /** Whether this user's role can take the resolving action. */
  canAct: boolean;
  /** Why the user can't act: their role, or dual control (they created or confirmed it). */
  blockedReason: "permission" | "dual_control" | null;
}

const TONE_RANK: Record<Tone, number> = { danger: 0, warning: 1, info: 2 };

/** SQL fragment restricting `col` (a fund id column) to the principal's fund scope. */
function fundFilter(tx: Tx, p: Principal, col: "f.id" | "x.fund_id") {
  if (!p.scopes.funds) return tx``;
  return col === "f.id"
    ? tx`AND f.id = ANY(${p.scopes.funds}::uuid[])`
    : tx`AND x.fund_id = ANY(${p.scopes.funds}::uuid[])`;
}

function item(
  partial: Pick<AttentionItem, "kind" | "key" | "tone" | "href"> & Partial<AttentionItem>,
): AttentionItem {
  return {
    objectId: null,
    fundId: null,
    fundName: null,
    label: null,
    date: null,
    amountCents: null,
    count: null,
    taxYear: null,
    canAct: true,
    blockedReason: null,
    ...partial,
  };
}

const actable = (p: Principal, action: Action) =>
  roleAllows(p.role, action)
    ? { canAct: true, blockedReason: null }
    : { canAct: false, blockedReason: "permission" as const };

// ---------------------------------------------------------------------------
// Totals and per-fund summary
// ---------------------------------------------------------------------------

async function fundSummaries(tx: Tx, p: Principal) {
  const showDistributed = can(p, "distribution:read");
  const rows = await tx<
    {
      id: string;
      name: string;
      investors: number;
      commitment_cents: bigint;
      contributed_cents: bigint;
      unfunded_cents: bigint;
      distributed_cents: bigint;
    }[]
  >`
    SELECT f.id, f.name,
           coalesce(ps.investors, 0)::int AS investors,
           coalesce(ps.commitment_cents, 0)::bigint AS commitment_cents,
           coalesce(ps.contributed_cents, 0)::bigint AS contributed_cents,
           coalesce(ps.unfunded_cents, 0)::bigint AS unfunded_cents,
           coalesce(ds.distributed_cents, 0)::bigint AS distributed_cents
    FROM funds f
    LEFT JOIN (
      SELECT fund_id, count(DISTINCT entity_id) AS investors, sum(commitment_cents) AS commitment_cents,
             sum(contributed_cents) AS contributed_cents, sum(unfunded_cents) AS unfunded_cents
      FROM positions GROUP BY fund_id
    ) ps ON ps.fund_id = f.id
    LEFT JOIN (
      -- LP distributions to date, from the position ledger (includes imported history).
      SELECT po.fund_id, sum(l.amount_cents) AS distributed_cents
      FROM position_ledger_entries l JOIN positions po ON po.id = l.position_id
      WHERE l.kind IN ('return_of_capital', 'pref_paid', 'profit')
      GROUP BY po.fund_id
    ) ds ON ds.fund_id = f.id
    WHERE true ${fundFilter(tx, p, "f.id")}
    ORDER BY f.created_at, f.id`;
  // An investor in two funds counts once.
  const [inv] = await tx<{ n: number }[]>`
    SELECT count(DISTINCT x.entity_id)::int AS n FROM positions x WHERE true ${fundFilter(tx, p, "x.fund_id")}`;
  const sum = (k: "commitment_cents" | "contributed_cents" | "unfunded_cents" | "distributed_cents") =>
    rows.reduce((s, r) => s + r[k], 0n);
  return {
    totals: {
      funds: rows.length,
      investors: inv?.n ?? 0,
      commitmentCents: sum("commitment_cents"),
      contributedCents: sum("contributed_cents"),
      unfundedCents: sum("unfunded_cents"),
      distributedCents: showDistributed ? sum("distributed_cents") : null,
    },
    funds: rows.map((r) => ({
      id: r.id,
      name: r.name,
      investors: r.investors,
      commitmentCents: r.commitment_cents,
      contributedCents: r.contributed_cents,
      unfundedCents: r.unfunded_cents,
      distributedCents: showDistributed ? r.distributed_cents : null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Needs attention
// ---------------------------------------------------------------------------

async function capitalCallItems(tx: Tx, p: Principal): Promise<AttentionItem[]> {
  const rows = await tx<
    {
      id: string;
      fund_id: string;
      fund_name: string;
      status: "draft" | "active";
      due_date: string;
      called_cents: bigint;
      outstanding_cents: bigint;
      unpaid_lines: number;
      overdue: boolean;
    }[]
  >`
    SELECT c.id, c.fund_id, f.name AS fund_name, c.status, c.due_date::text,
           coalesce(sum(l.amount_cents), 0)::bigint AS called_cents,
           coalesce(sum(l.amount_cents - l.paid_cents), 0)::bigint AS outstanding_cents,
           count(l.id) FILTER (WHERE l.paid_cents < l.amount_cents)::int AS unpaid_lines,
           c.due_date < current_date AS overdue
    FROM capital_calls c
    JOIN funds f ON f.id = c.fund_id
    LEFT JOIN capital_call_lines l ON l.capital_call_id = c.id
    WHERE c.status IN ('draft', 'active') ${fundFilter(tx, p, "f.id")}
    GROUP BY c.id, f.name
    HAVING c.status = 'draft' OR coalesce(sum(l.amount_cents - l.paid_cents), 0) > 0
    ORDER BY c.due_date, c.id`;
  return rows.map((c) => {
    const base = {
      key: `capital_call:${c.id}`,
      href: `/app/capital-calls/${c.id}`,
      objectId: c.id,
      fundId: c.fund_id,
      fundName: c.fund_name,
      date: c.due_date,
    };
    if (c.status === "draft")
      return item({
        ...base,
        kind: "capital_call_draft",
        tone: "info",
        amountCents: c.called_cents,
        ...actable(p, "capital_call:activate"),
      });
    return item({
      ...base,
      kind: c.overdue ? "capital_call_overdue" : "capital_call_open",
      tone: c.overdue ? "danger" : "warning",
      amountCents: c.outstanding_cents,
      count: c.unpaid_lines,
      ...actable(p, "funding:record"),
    });
  });
}

async function distributionItems(tx: Tx, p: Principal): Promise<AttentionItem[]> {
  const rows = await tx<
    {
      id: string;
      fund_id: string;
      fund_name: string;
      status: string;
      distribution_date: string;
      total_cents: bigint;
      created_by: string | null;
      confirmed_by: string | null;
      failed_payments: number;
      dual_control: boolean;
    }[]
  >`
    SELECT d.id, d.fund_id, f.name AS fund_name, d.status, d.distribution_date::text, d.total_cents,
           d.created_by, d.confirmed_by,
           coalesce(fp.n, 0)::int AS failed_payments,
           o.dual_control_distributions AS dual_control
    FROM distributions d
    JOIN funds f ON f.id = d.fund_id
    JOIN organizations o ON o.id = d.organization_id
    LEFT JOIN (
      -- Lines whose payment was returned and hasn't been made again.
      SELECT li.distribution_id, count(DISTINCT li.id) AS n
      FROM distribution_line_items li JOIN payments pay ON pay.distribution_line_item_id = li.id
      WHERE pay.status = 'error' AND (li.payment_id IS NULL OR li.payment_id = pay.id)
      GROUP BY li.distribution_id
    ) fp ON fp.distribution_id = d.id
    WHERE d.status IN ('draft', 'confirmed', 'authorized', 'sending', 'partially_failed') ${fundFilter(tx, p, "f.id")}
    ORDER BY d.distribution_date, d.id`;
  return rows.map((d) => {
    const base = {
      key: `distribution:${d.id}`,
      href: `/app/distributions/${d.id}`,
      objectId: d.id,
      fundId: d.fund_id,
      fundName: d.fund_name,
      date: d.distribution_date,
      amountCents: d.total_cents,
    };
    if (d.status === "partially_failed" || d.failed_payments > 0)
      return item({
        ...base,
        kind: "distribution_payments_failed",
        tone: "danger",
        count: d.failed_payments,
        ...actable(p, "distribution:write"),
      });
    if (d.status === "draft")
      return item({
        ...base,
        kind: "distribution_to_confirm",
        tone: "info",
        ...actable(p, "distribution:write"),
      });
    if (d.status === "confirmed") {
      // Dual control: whoever created or confirmed the run can't also authorize it (DIST-02 AC).
      const ownRun = d.dual_control && (d.created_by === p.userId || d.confirmed_by === p.userId);
      const role = actable(p, "distribution:authorize");
      return item({
        ...base,
        kind: "distribution_to_authorize",
        tone: "warning",
        ...(role.canAct && ownRun ? { canAct: false, blockedReason: "dual_control" as const } : role),
      });
    }
    return item({
      ...base,
      kind: "distribution_to_pay",
      tone: "warning",
      ...actable(p, "distribution:write"),
    });
  });
}

async function subscriptionItems(tx: Tx, p: Principal): Promise<AttentionItem[]> {
  const rows = await tx<
    {
      offering_id: string;
      offering_name: string;
      fund_id: string;
      fund_name: string;
      n: number;
      amount_cents: bigint;
    }[]
  >`
    SELECT o.id AS offering_id, o.name AS offering_name, f.id AS fund_id, f.name AS fund_name,
           count(*)::int AS n, sum(k.amount_cents)::bigint AS amount_cents
    FROM subscriptions s
    JOIN commitments k ON k.id = s.commitment_id
    JOIN offerings o ON o.id = k.offering_id
    JOIN funds f ON f.id = o.fund_id
    WHERE s.status = 'signed' ${fundFilter(tx, p, "f.id")}
      ${p.scopes.offerings ? tx`AND o.id = ANY(${p.scopes.offerings}::uuid[])` : tx``}
    GROUP BY o.id, f.id
    ORDER BY min(s.signed_at) NULLS LAST, o.id`;
  return rows.map((r) =>
    item({
      kind: "subscriptions_to_countersign",
      key: `subscriptions:${r.offering_id}`,
      tone: "warning",
      href: `/app/offerings/${r.offering_id}`,
      objectId: r.offering_id,
      fundId: r.fund_id,
      fundName: r.fund_name,
      label: r.offering_name,
      count: r.n,
      amountCents: r.amount_cents,
      ...actable(p, "subscription:countersign"),
    }),
  );
}

async function k1Items(tx: Tx, p: Principal): Promise<AttentionItem[]> {
  const rows = await tx<
    {
      id: string;
      fund_id: string;
      fund_name: string;
      tax_year: number;
      status: "review" | "failed";
      unresolved: number;
    }[]
  >`
    SELECT b.id, b.fund_id, f.name AS fund_name, b.tax_year, b.status,
           count(i.id) FILTER (WHERE i.match_status IN ('ambiguous', 'unmatched'))::int AS unresolved
    FROM k1_batches b
    JOIN funds f ON f.id = b.fund_id
    LEFT JOIN k1_batch_items i ON i.batch_id = b.id
    WHERE b.status IN ('review', 'failed') ${fundFilter(tx, p, "f.id")}
    GROUP BY b.id, f.name
    ORDER BY b.created_at, b.id`;
  return rows.map((b) =>
    item({
      kind: b.status === "failed" ? "k1_failed" : "k1_review",
      key: `k1_batch:${b.id}`,
      tone: b.status === "failed" ? "danger" : "warning",
      href: b.status === "failed" ? "/app/documents/k1/new" : `/app/documents/k1/${b.id}`,
      objectId: b.id,
      fundId: b.fund_id,
      fundName: b.fund_name,
      taxYear: b.tax_year,
      count: b.status === "review" ? b.unresolved : null,
      ...actable(p, b.status === "failed" ? "document:write" : "document:publish"),
    }),
  );
}

async function documentItems(tx: Tx, p: Principal): Promise<AttentionItem[]> {
  const cats = p.scopes.docCategories;
  const [r] = await tx<{ scan_failed: number; to_review: number }[]>`
    SELECT count(*) FILTER (WHERE d.scan_status IN ('infected', 'error'))::int AS scan_failed,
           count(*) FILTER (
             WHERE (SELECT require_document_review FROM organizations WHERE id = d.organization_id)
               AND d.scan_status = 'clean' AND d.published_at IS NULL AND d.review_status <> 'approved'
           )::int AS to_review
    FROM documents d
    WHERE d.storage_key <> '' AND d.superseded_by IS NULL AND d.published_at IS NULL
      ${p.scopes.funds ? tx`AND (d.fund_id IS NULL OR d.fund_id = ANY(${p.scopes.funds}::uuid[]))` : tx``}
      ${cats ? tx`AND d.category::text = ANY(${cats}::text[])` : tx``}`;
  const out: AttentionItem[] = [];
  if (r && r.scan_failed > 0)
    out.push(
      item({
        kind: "documents_scan_failed",
        key: "documents:scan_failed",
        tone: "danger",
        href: "/app/documents",
        count: r.scan_failed,
        ...actable(p, "document:write"),
      }),
    );
  if (r && r.to_review > 0)
    out.push(
      item({
        kind: "documents_to_review",
        key: "documents:to_review",
        tone: "warning",
        href: "/app/documents",
        count: r.to_review,
        ...actable(p, "document:publish"),
      }),
    );
  return out;
}

// ---------------------------------------------------------------------------
// Recent activity (the audit log, PLT-04, in plain words)
// ---------------------------------------------------------------------------

const NOUNS: Record<string, string> = {
  fund: "a fund",
  equity_class: "an equity class",
  fund_nav: "a fund value (NAV)",
  capital_call: "a capital call",
  capital_call_line: "a capital call amount",
  payment: "a payment",
  waterfall_plan: "a waterfall plan",
  distribution: "a distribution",
  distribution_line_item: "a distribution line",
  bank_account_ref: "bank details",
  offering: "an offering",
  offering_access: "offering access",
  commitment: "a commitment",
  subscription: "a subscription",
  contact: "a contact",
  investing_entity: "an investing entity",
  invitation: "an invitation",
  membership: "a team member",
  document: "a document",
  k1_batch: "a tax document batch",
  k1_batch_item: "a tax document match",
  communication: "an investor update",
  import_batch: "an import",
  report: "a report",
  report_job: "a report",
  organization: "the organization",
  audit_log: "the audit log",
};

const STATUS_VERBS: Record<string, string> = {
  active: "Activated",
  closed: "Closed",
  confirmed: "Confirmed",
  authorized: "Authorized",
  sending: "Recorded payments for",
  completed: "Recorded payments for",
  countersigned: "Countersigned",
  funding_pending: "Requested funding for",
  funded: "Marked funded",
  accepted: "Accepted",
  declined: "Declined",
  withdrawn: "Withdrew",
  started: "Reopened",
  queued: "Started matching",
  review: "Finished matching",
  published: "Published",
  failed: "Failed processing",
  sent: "Sent",
  scheduled: "Scheduled",
};

const VERBS: Record<string, string> = {
  create: "Created",
  update: "Updated",
  delete: "Deleted",
  export: "Exported",
  notify: "Sent reminders for",
  state_change: "Changed",
};

/** Turn an audit entry into a short sentence, e.g. "Activated a capital call". */
export function describeAudit(action: string, objectType: string, diffs: unknown): string {
  const noun = NOUNS[objectType] ?? objectType.replace(/_/g, " ");
  const d = (diffs && typeof diffs === "object" ? diffs : {}) as Record<string, unknown>;
  if (action === "create" && objectType === "payment") return "Recorded a payment";
  if (action === "payment_returned") return `Recorded a returned payment for ${noun}`;
  if (action === "create" && objectType === "organization") return "Created the organization";
  if (objectType === "document" && d.published === true) return "Published a document";
  if (objectType === "document" && d.review_status === "approved") return "Approved a document";
  if (objectType === "document" && typeof d.scan_status === "string")
    return d.scan_status === "clean" ? "Uploaded a document" : "Uploaded a document that failed scanning";
  if (action === "state_change" || action === "update") {
    const s = d.status;
    const to =
      typeof s === "string"
        ? s
        : s && typeof s === "object" && typeof (s as { to?: unknown }).to === "string"
          ? (s as { to: string }).to
          : null;
    if (to && STATUS_VERBS[to]) return `${STATUS_VERBS[to]} ${noun}`;
  }
  return `${VERBS[action] ?? action.charAt(0).toUpperCase() + action.slice(1)} ${noun}`;
}

function activityHref(objectType: string, objectId: string | null, fundId: string | null): string | null {
  if (!objectId) return null;
  switch (objectType) {
    case "fund":
      return `/app/funds/${objectId}`;
    case "capital_call":
      return `/app/capital-calls/${objectId}`;
    case "distribution":
      return `/app/distributions/${objectId}`;
    case "k1_batch":
      return `/app/documents/k1/${objectId}`;
    case "offering":
      return `/app/offerings/${objectId}`;
    case "communication":
      return `/app/updates/${objectId}`;
    case "document":
      return "/app/documents";
    case "contact":
    case "investing_entity":
      return "/app/investors";
    default:
      return fundId ? `/app/funds/${fundId}` : null;
  }
}

async function recentActivity(tx: Tx, p: Principal, limit = 10) {
  // Map each entry to the fund it belongs to (when it belongs to one), so fund-scoped users only see
  // activity for their funds. Logins/MFA changes and reads are left out: they aren't fund activity.
  const rows = await tx<
    {
      seq: bigint;
      at: Date;
      action: string;
      object_type: string;
      object_id: string | null;
      diffs: unknown;
      actor_name: string | null;
      fund_id: string | null;
      fund_name: string | null;
    }[]
  >`
    SELECT x.*, f.name AS fund_name FROM (
      SELECT a.seq, a.at, a.action, a.object_type, a.object_id, a.field_diffs_json AS diffs,
             coalesce(nullif(u.display_name, ''), u.email) AS actor_name,
             CASE a.object_type
               WHEN 'fund' THEN a.object_id
               WHEN 'fund_nav' THEN a.object_id
               WHEN 'equity_class' THEN (SELECT fund_id FROM equity_classes WHERE id = a.object_id)
               WHEN 'capital_call' THEN (SELECT fund_id FROM capital_calls WHERE id = a.object_id)
               WHEN 'capital_call_line' THEN (SELECT c.fund_id FROM capital_call_lines l
                                              JOIN capital_calls c ON c.id = l.capital_call_id WHERE l.id = a.object_id)
               WHEN 'waterfall_plan' THEN (SELECT fund_id FROM waterfall_plans WHERE id = a.object_id)
               WHEN 'distribution' THEN (SELECT fund_id FROM distributions WHERE id = a.object_id)
               WHEN 'distribution_line_item' THEN (SELECT d.fund_id FROM distribution_line_items l
                                                   JOIN distributions d ON d.id = l.distribution_id WHERE l.id = a.object_id)
               WHEN 'payment' THEN (SELECT coalesce(c.fund_id, d.fund_id) FROM payments pay
                                    LEFT JOIN capital_call_lines cl ON cl.id = (a.field_diffs_json->>'capital_call_line')::uuid
                                    LEFT JOIN capital_calls c ON c.id = cl.capital_call_id
                                    LEFT JOIN distribution_line_items dl ON dl.id = pay.distribution_line_item_id
                                    LEFT JOIN distributions d ON d.id = dl.distribution_id
                                    WHERE pay.id = a.object_id)
               WHEN 'k1_batch' THEN (SELECT fund_id FROM k1_batches WHERE id = a.object_id)
               WHEN 'document' THEN (SELECT fund_id FROM documents WHERE id = a.object_id)
               WHEN 'offering' THEN (SELECT fund_id FROM offerings WHERE id = a.object_id)
               WHEN 'subscription' THEN (SELECT o.fund_id FROM subscriptions s JOIN commitments k ON k.id = s.commitment_id
                                         JOIN offerings o ON o.id = k.offering_id WHERE s.id = a.object_id)
             END AS fund_id
      FROM audit_log a
      LEFT JOIN memberships m ON m.user_id = a.actor_user_id AND m.organization_id = a.organization_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE a.action NOT IN ('read', 'read_sensitive') AND a.object_type <> 'user'
    ) x
    LEFT JOIN funds f ON f.id = x.fund_id
    WHERE true ${fundFilter(tx, p, "x.fund_id")}
    ORDER BY x.at DESC, x.seq DESC
    LIMIT ${limit}`;
  return rows.map((a) => ({
    seq: a.seq,
    at: a.at,
    actorName: a.actor_name,
    action: a.action,
    objectType: a.object_type,
    objectId: a.object_id,
    summary: describeAudit(a.action, a.object_type, a.diffs),
    fundId: a.fund_id,
    fundName: a.fund_name,
    href: activityHref(a.object_type, a.object_id, a.fund_id),
  }));
}

// ---------------------------------------------------------------------------

export async function dashboardRoutes(app: FastifyInstance) {
  app.get("/dashboard", async (req) =>
    read(req, "org:read", async (tx, p) => {
      const summary = can(p, "fund:read") && can(p, "captable:read") ? await fundSummaries(tx, p) : null;

      const checks: [AttentionArea, Action, (tx: Tx, p: Principal) => Promise<AttentionItem[]>][] = [
        ["capital_calls", "capital_call:read", capitalCallItems],
        ["distributions", "distribution:read", distributionItems],
        ["subscriptions", "subscription:read", subscriptionItems],
        ["k1", "document:read", k1Items],
        ["documents", "document:read", documentItems],
      ];
      const checked: AttentionArea[] = [];
      const items: AttentionItem[] = [];
      for (const [area, action, load] of checks) {
        if (!can(p, action)) continue;
        if (area === "k1" && !canSeeDocCategory(p, "k1")) continue;
        checked.push(area);
        items.push(...(await load(tx, p)));
      }
      // Most urgent first; the loaders already sort by date within each area.
      const ranked = items
        .map((it, i) => ({ it, i }))
        .sort((a, b) => TONE_RANK[a.it.tone] - TONE_RANK[b.it.tone] || a.i - b.i)
        .map((x) => x.it);

      return {
        totals: summary?.totals ?? null,
        funds: summary?.funds ?? null,
        attention: { checked, items: ranked },
        activity: can(p, "audit:read") ? await recentActivity(tx, p) : null,
      };
    }),
  );
}
