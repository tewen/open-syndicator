// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { useToast } from "@/components/ui/Toast";
import { errorMessage, isApiError, lpApi, saveFile, type LpHolding, type LpTransaction } from "@/lib/api";
import { formatPercent } from "@/lib/decimal";
import { formatDate, humanize } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { TRANSACTION_LABEL } from "./labels";
import { LpCapitalCalls } from "./LpCapitalCalls";
import { LpSubscriptions } from "./LpSubscriptions";

const holdingColumns: Column<LpHolding>[] = [
  { id: "fund", header: "Investment", primary: true, cell: (h) => h.fundName },
  { id: "entity", header: "Investing as", cell: (h) => h.entityName },
  { id: "class", header: "Class", cell: (h) => h.className },
  { id: "commitment", header: "Commitment", numeric: true, cell: (h) => formatCents(h.commitmentCents) },
  { id: "contributed", header: "Contributed", numeric: true, cell: (h) => formatCents(h.contributedCents) },
  { id: "distributed", header: "Distributed", numeric: true, cell: (h) => formatCents(h.distributedCents) },
  {
    id: "value",
    header: "Current value",
    numeric: true,
    cell: (h) =>
      h.navCents === null ? <span className="text-fg-muted">Not reported</span> : formatCents(h.navCents),
  },
  { id: "own", header: "Ownership", numeric: true, cell: (h) => formatPercent(h.projectPct, 4) },
];

const txColumns: Column<LpTransaction & { key: string }>[] = [
  { id: "date", header: "Date", primary: true, cell: (t) => formatDate(t.date) },
  {
    id: "type",
    header: "Type",
    cell: (t) => `${TRANSACTION_LABEL[t.type] ?? humanize(t.type)}${t.returned ? " (payment returned)" : ""}`,
  },
  { id: "fund", header: "Investment", cell: (t) => t.fundName },
  { id: "entity", header: "Investing as", cell: (t) => t.entityName, hideOnMobile: true },
  { id: "method", header: "Method", cell: (t) => (t.method ? humanize(t.method) : "—"), hideOnMobile: true },
  { id: "amount", header: "Amount", numeric: true, cell: (t) => formatCents(t.amountCents) },
];

export function LpInvestments() {
  const toast = useToast();
  const dashboard = useQuery((s) => lpApi.dashboard(s), []);
  const tx = useQuery((s) => lpApi.transactions(s), []);
  const [exporting, setExporting] = useState(false);

  return (
    <div className="flex flex-col gap-8">
      <LpCapitalCalls />

      <section aria-labelledby="holdings-h" className="flex flex-col gap-3">
        <h2 id="holdings-h" className="text-lg font-semibold">
          Holdings
        </h2>
        <QueryView query={dashboard} what="Your holdings">
          {(d) => (
            <ResponsiveTable
              caption="Holdings"
              columns={holdingColumns}
              rows={d.holdings}
              rowKey={(h) => h.positionId}
              empty={
                <EmptyState
                  headingLevel={3}
                  title="No investments yet"
                  description="Funded investments will appear here."
                />
              }
            />
          )}
        </QueryView>
      </section>

      <LpSubscriptions />

      <section aria-labelledby="tx-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="tx-h" className="text-lg font-semibold">
            Transactions
          </h2>
          <Button
            variant="secondary"
            loading={exporting}
            loadingLabel="Preparing CSV"
            onClick={async () => {
              setExporting(true);
              try {
                saveFile(await lpApi.transactionsCsv());
              } catch (err) {
                if (!(isApiError(err) && err.redirecting))
                  toast.show({ title: "Export failed", description: errorMessage(err), tone: "danger" });
              } finally {
                setExporting(false);
              }
            }}
          >
            Download CSV
          </Button>
        </div>
        <QueryView query={tx} what="Transactions">
          {(d) => (
            <ResponsiveTable
              caption="Transactions"
              columns={txColumns}
              rows={d.items.map((t, i) => ({ ...t, key: `${t.date}-${i}` }))}
              rowKey={(t) => t.key}
              empty={
                <EmptyState
                  headingLevel={3}
                  title="No transactions yet"
                  description="Contributions and distributions will appear here."
                />
              }
            />
          )}
        </QueryView>
      </section>
    </div>
  );
}
