// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { LoadingBlocks, QueryView } from "@/components/data/QueryView";
import { StatusPill } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { StatTile } from "@/components/ui/StatTile";
import {
  dashboardApi,
  type Dashboard,
  type DashboardActivity,
  type DashboardAttentionArea,
  type DashboardAttentionItem,
  type DashboardFund,
} from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

const money = (c: string | null) => (c === null ? "—" : formatCents(c, { wholeDollars: true }));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whole-number percentage of a over b using BigInt (no float math on money). */
function percentOf(a: string, b: string): string | null {
  const den = BigInt(b);
  return den === 0n ? null : `${(BigInt(a) * 100n) / den}%`;
}

// ---------------------------------------------------------------------------
// Needs attention
// ---------------------------------------------------------------------------

const PILL: Record<DashboardAttentionItem["kind"], string> = {
  capital_call_overdue: "Overdue",
  capital_call_open: "Awaiting funds",
  capital_call_draft: "Draft",
  distribution_payments_failed: "Payment failed",
  distribution_to_authorize: "Authorize",
  distribution_to_confirm: "Draft",
  distribution_to_pay: "Ready to pay",
  subscriptions_to_countersign: "Countersign",
  k1_failed: "Failed",
  k1_review: "Review",
  documents_scan_failed: "Scan failed",
  documents_to_review: "Review",
};

/** Title and one-line detail for an attention item. */
export function describeAttention(i: DashboardAttentionItem): { title: string; detail: string } {
  const fund = i.fundName ? ` · ${i.fundName}` : "";
  const n = i.count ?? 0;
  switch (i.kind) {
    case "capital_call_overdue":
      return {
        title: `Capital call overdue since ${formatDate(i.date)}`,
        detail: `${money(i.amountCents)} outstanding from ${plural(n, "investor")}${fund}`,
      };
    case "capital_call_open":
      return {
        title: `Capital call due ${formatDate(i.date)}`,
        detail: `${money(i.amountCents)} outstanding from ${plural(n, "investor")}${fund}`,
      };
    case "capital_call_draft":
      return {
        title: "Draft capital call to review and activate",
        detail: `${money(i.amountCents)} due ${formatDate(i.date)}${fund}`,
      };
    case "distribution_payments_failed":
      return {
        title: n > 0 ? `${plural(n, "distribution payment")} failed` : "Distribution payments failed",
        detail: `${money(i.amountCents)} distribution on ${formatDate(i.date)}${fund}`,
      };
    case "distribution_to_authorize":
      return {
        title: "Distribution waiting for authorization",
        detail: `${money(i.amountCents)} on ${formatDate(i.date)}${fund}`,
      };
    case "distribution_to_confirm":
      return {
        title: "Draft distribution to review and confirm",
        detail: `${money(i.amountCents)} on ${formatDate(i.date)}${fund}`,
      };
    case "distribution_to_pay":
      return {
        title: "Authorized distribution to pay",
        detail: `${money(i.amountCents)} on ${formatDate(i.date)}${fund}`,
      };
    case "subscriptions_to_countersign":
      return {
        title: `${plural(n, "subscription")} to countersign`,
        detail: `${money(i.amountCents)} in ${i.label ?? "an offering"}${fund}`,
      };
    case "k1_failed":
      return {
        title: `${i.taxYear ?? ""} tax document upload failed`.trim(),
        detail: `Upload the ZIP file again${fund}`,
      };
    case "k1_review":
      return {
        title: `${i.taxYear ?? ""} tax documents ready to review`.trim(),
        detail: `${n > 0 ? `${plural(n, "file")} need a match` : "All files matched"}${fund}`,
      };
    case "documents_scan_failed":
      return {
        title: `${plural(n, "document")} failed the virus scan`,
        detail: "Replace the file with a clean copy",
      };
    case "documents_to_review":
      return {
        title: `${plural(n, "document")} waiting for review`,
        detail: "A reviewer other than the uploader approves before publishing",
      };
  }
}

function blockedNote(i: DashboardAttentionItem): string | null {
  if (i.blockedReason === "dual_control")
    return "Another admin must authorize this: you created or confirmed it.";
  if (i.blockedReason === "permission") return "Your role can view this; an admin takes the next step.";
  return null;
}

const AREA_LABEL: Record<DashboardAttentionArea, string> = {
  capital_calls: "capital calls",
  distributions: "distributions",
  subscriptions: "subscriptions",
  k1: "tax documents",
  documents: "documents",
};

function listPhrase(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function Attention({ attention }: { attention: Dashboard["attention"] }) {
  const { items, checked } = attention;
  return (
    <Card
      title="Needs attention"
      aria-label="Needs attention"
      description={items.length > 0 ? plural(items.length, "item") : "Nothing is waiting on you right now."}
    >
      {items.length === 0 ? (
        <p className="text-fg-muted">
          {checked.length > 0
            ? `No open items in ${listPhrase(checked.map((a) => AREA_LABEL[a]))}.`
            : "Your role doesn't include any work queues."}
        </p>
      ) : (
        <ul className="-my-2 flex flex-col divide-y divide-border">
          {items.map((i) => {
            const { title, detail } = describeAttention(i);
            const note = blockedNote(i);
            return (
              <li key={i.key}>
                <Link
                  href={i.href}
                  className="group flex min-h-tap flex-col gap-1 py-3 no-underline sm:flex-row sm:items-start sm:gap-3"
                >
                  <span className="shrink-0 sm:w-36">
                    <StatusPill tone={i.tone}>{PILL[i.kind]}</StatusPill>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words text-brand-text group-hover:underline">
                      {title}
                    </span>
                    <span className="block text-sm break-words text-fg-muted">{detail}</span>
                    {note ? <span className="block text-sm text-fg-muted">{note}</span> : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Totals and funds
// ---------------------------------------------------------------------------

const fundColumns: Column<DashboardFund>[] = [
  { id: "name", header: "Fund", primary: true, cell: (f) => f.name },
  { id: "investors", header: "Investors", numeric: true, cell: (f) => f.investors },
  { id: "committed", header: "Committed", numeric: true, cell: (f) => money(f.commitmentCents) },
  { id: "contributed", header: "Contributed", numeric: true, cell: (f) => money(f.contributedCents) },
  {
    id: "unfunded",
    header: "Unfunded",
    numeric: true,
    cell: (f) => money(f.unfundedCents),
    hideOnMobile: true,
  },
  { id: "distributed", header: "Distributed", numeric: true, cell: (f) => money(f.distributedCents) },
];

function Totals({ totals, funds }: { totals: NonNullable<Dashboard["totals"]>; funds: DashboardFund[] }) {
  const called = percentOf(totals.contributedCents, totals.commitmentCents);
  return (
    <section aria-labelledby="totals-h" className="flex flex-col gap-3">
      <h2 id="totals-h" className="text-lg font-semibold">
        Your funds
      </h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile label="Funds" value={totals.funds} />
        <StatTile label="Investors" value={totals.investors} sublabel="With a position" />
        <StatTile
          className="col-span-2 sm:col-span-1"
          label="Committed"
          value={money(totals.commitmentCents)}
        />
        <StatTile
          className="col-span-2 sm:col-span-1"
          label="Contributed"
          value={money(totals.contributedCents)}
          sublabel={called ? `${called} of commitments` : undefined}
        />
        <StatTile
          className="col-span-2 sm:col-span-1"
          label="Unfunded"
          value={money(totals.unfundedCents)}
          sublabel="Still callable"
        />
        {totals.distributedCents !== null ? (
          <StatTile
            className="col-span-2 sm:col-span-1"
            label="Distributed"
            value={money(totals.distributedCents)}
            sublabel="To investors, to date"
          />
        ) : null}
      </div>
      {funds.length > 1 ? (
        <ResponsiveTable
          caption="Funds at a glance"
          columns={fundColumns.filter((c) => c.id !== "distributed" || totals.distributedCents !== null)}
          rows={funds}
          rowKey={(f) => f.id}
          rowHref={(f) => `/app/funds/${f.id}`}
        />
      ) : funds[0] ? (
        <p className="text-sm text-fg-muted">
          <Link href={`/app/funds/${funds[0].id}`} className="inline-flex min-h-tap items-center font-medium">
            Open {funds[0].name}
          </Link>
        </p>
      ) : null}
    </section>
  );
}

function GettingStarted() {
  const steps = [
    {
      title: "Create a fund",
      body: "Set up the fund or syndication and its equity classes.",
      href: "/app/funds",
      cta: "Go to Funds",
    },
    {
      title: "Bring in your investors",
      body: "Import contacts, positions and past contributions from a spreadsheet. Every import can be rolled back.",
      href: "/app/investors/import",
      cta: "Import from CSV",
    },
    {
      title: "Raise capital",
      body: "Publish an offering and take subscriptions online.",
      href: "/app/offerings/new",
      cta: "New offering",
    },
  ];
  return (
    <Card title="Get started" description="Three steps to see your funds here.">
      <ol className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {steps.map((s, n) => (
          <li key={s.href} className="flex flex-col items-start gap-2">
            <span className="flex items-center gap-2 font-semibold">
              <span
                className="num inline-flex size-7 items-center justify-center rounded-full bg-brand-soft text-sm text-brand-text"
                aria-hidden="true"
              >
                {n + 1}
              </span>
              {s.title}
            </span>
            <span className="text-sm text-fg-muted">{s.body}</span>
            <ButtonLink href={s.href} variant={n === 0 ? "primary" : "secondary"}>
              {s.cta}
            </ButtonLink>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Recent activity
// ---------------------------------------------------------------------------

function Activity({ items }: { items: DashboardActivity[] }) {
  return (
    <Card title="Recent activity">
      {items.length === 0 ? (
        <EmptyState
          headingLevel={3}
          title="No activity yet"
          description="Changes across your funds will appear here."
          className="border-0"
        />
      ) : (
        <ul className="-my-2 flex flex-col divide-y divide-border">
          {items.map((a) => {
            const meta = [a.actorName ?? "System", a.fundName, formatDateTime(a.at)].filter(Boolean);
            return (
              <li key={a.seq} className="flex flex-col py-2">
                {a.href ? (
                  <Link
                    href={a.href}
                    className="inline-flex min-h-tap items-center self-start font-medium break-words"
                  >
                    {a.summary}
                  </Link>
                ) : (
                  <span className="flex min-h-tap items-center font-medium break-words">{a.summary}</span>
                )}
                <span className="text-sm break-words text-fg-muted">{meta.join(" · ")}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------

export function DashboardPage() {
  const query = useQuery((s) => dashboardApi.get(s), []);
  return (
    <QueryView
      query={query}
      what="The dashboard"
      loading={<LoadingBlocks label="Loading dashboard" rows={4} />}
    >
      {(d) => (
        <div className="flex flex-col gap-6">
          {d.totals && d.totals.funds === 0 ? (
            <>
              <GettingStarted />
              {d.attention.items.length > 0 ? <Attention attention={d.attention} /> : null}
            </>
          ) : (
            <>
              <Attention attention={d.attention} />
              {d.totals && d.funds ? <Totals totals={d.totals} funds={d.funds} /> : null}
            </>
          )}
          {d.activity ? <Activity items={d.activity} /> : null}
        </div>
      )}
    </QueryView>
  );
}
