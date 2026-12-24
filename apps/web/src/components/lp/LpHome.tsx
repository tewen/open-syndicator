// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { ErrorPanel, LoadingBlocks, QueryView } from "@/components/data/QueryView";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatTile } from "@/components/ui/StatTile";
import { lpApi } from "@/lib/api";
import { formatMultiple, formatPercent } from "@/lib/decimal";
import { formatDate } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

export function LpHome() {
  const dashboard = useQuery((s) => lpApi.dashboard(s), []);
  const updates = useQuery((s) => lpApi.updates(s), []);
  const bank = useQuery((s) => lpApi.bankDetails(s), []);
  const calls = useQuery((s) => lpApi.capitalCalls(s), []);
  const due = calls.data?.items.filter((c) => c.outstandingCents !== "0") ?? [];
  const bankNeeded = bank.data?.items.filter((i) => i.bankDetails.state === "needed").length ?? 0;

  return (
    <div className="flex flex-col gap-6">
      {due.length > 0 ? (
        <Card
          title={due.length === 1 ? "Capital call due" : `${due.length} capital calls due`}
          description={due
            .map((c) => `${c.fundName}: ${formatCents(c.outstandingCents)} by ${formatDate(c.dueDate)}`)
            .join(" · ")}
          actions={<ButtonLink href="/portal/investments">See how to pay</ButtonLink>}
        />
      ) : null}
      {bankNeeded > 0 ? (
        <Card
          title="Confirm your bank details"
          description={
            bankNeeded === 1
              ? "A distribution is ready to be paid to you by direct deposit."
              : `${bankNeeded} distributions are ready to be paid to you by direct deposit.`
          }
          actions={<ButtonLink href="/portal/bank-details">Confirm bank details</ButtonLink>}
        />
      ) : null}
      <QueryView
        query={dashboard}
        what="Your summary"
        loading={<LoadingBlocks label="Loading your summary" rows={3} />}
      >
        {(d) =>
          d.delegate || !d.totals ? (
            <Card title="Tax documents">
              <p className="mb-4 text-fg-muted">
                You have access to tax documents for the investors you support.
              </p>
              <ButtonLink href="/portal/tax-center">Open Tax Center</ButtonLink>
            </Card>
          ) : (
            <>
              <section aria-labelledby="summary-h">
                <h2 id="summary-h" className="sr-only">
                  Summary
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StatTile label="Contributed" value={formatCents(d.totals.contributedCents)} />
                  <StatTile label="Distributions received" value={formatCents(d.totals.distributedCents)} />
                  <StatTile
                    label="Current value"
                    value={formatCents(d.totals.currentValueCents)}
                    sublabel={
                      d.holdings.some((h) => h.navCents === null)
                        ? "Some investments have no reported value yet"
                        : "Based on the latest reported values"
                    }
                  />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
                  <StatTile
                    label="IRR"
                    value={formatPercent(d.totals.irr, 1)}
                    sublabel="Annualized, net to you"
                  />
                  <StatTile label="Equity multiple" value={formatMultiple(d.totals.equityMultiple)} />
                  <StatTile
                    label="DPI"
                    value={formatMultiple(d.totals.dpi)}
                    sublabel="Distributions ÷ contributions"
                  />
                  <StatTile
                    label="RVPI"
                    value={formatMultiple(d.totals.rvpi)}
                    sublabel="Current value ÷ contributions"
                  />
                  <StatTile
                    label="TVPI"
                    value={formatMultiple(d.totals.tvpi)}
                    sublabel="Total value ÷ contributions"
                  />
                </div>
              </section>
              <Card
                title="Your investments"
                actions={
                  d.holdings.length ? (
                    <Link
                      href="/portal/investments"
                      className="inline-flex min-h-tap items-center text-sm font-medium"
                    >
                      View all
                    </Link>
                  ) : null
                }
              >
                {d.holdings.length === 0 ? (
                  <p className="text-fg-muted">You don&apos;t have any funded investments yet.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border">
                    {d.holdings.slice(0, 4).map((h) => (
                      <li
                        key={h.positionId}
                        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0">
                          <span className="block font-medium">{h.fundName}</span>
                          <span className="block text-sm text-fg-muted">
                            {h.entityName} · {h.className}
                          </span>
                        </span>
                        <span className="num text-right">
                          <span className="block font-medium">{formatCents(h.contributedCents)}</span>
                          <span className="block text-sm text-fg-muted">contributed</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )
        }
      </QueryView>

      <Card
        title="Latest updates"
        actions={
          <Link href="/portal/updates" className="inline-flex min-h-tap items-center text-sm font-medium">
            All updates
          </Link>
        }
      >
        {updates.status === "error" && !updates.data ? (
          <ErrorPanel what="Updates" message={updates.error} onRetry={updates.reload} />
        ) : !updates.data ? (
          <LoadingBlocks label="Loading updates" rows={2} />
        ) : updates.data.items.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="Nothing new"
            description="Updates from your sponsors will appear here."
            className="border-0"
          />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {updates.data.items.slice(0, 3).map((u) => (
              <li key={u.id}>
                <Link
                  href={`/portal/updates/${u.id}`}
                  className="flex min-h-tap flex-col justify-center py-2 no-underline hover:underline"
                >
                  <span className="font-medium text-brand-text">{u.subject}</span>
                  <span className="text-sm text-fg-muted">{formatDate(u.sentAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
