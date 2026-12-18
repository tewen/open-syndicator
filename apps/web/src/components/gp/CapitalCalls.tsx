// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FundScope } from "@/components/data/FundSelect";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { capitalCallsApi, type CapitalCall, type CapitalCallMode, type Fund } from "@/lib/api";
import { formatPercent, percentToFraction } from "@/lib/decimal";
import { formatDate, todayIso } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

const columns: Column<CapitalCall>[] = [
  { id: "due", header: "Due", primary: true, cell: (c) => formatDate(c.dueDate) },
  { id: "status", header: "Status", cell: (c) => <StatusFor status={c.status} /> },
  {
    id: "basis",
    header: "Basis",
    cell: (c) => (c.mode === "pct_of_unfunded" ? `${formatPercent(c.pct, 2)} of unfunded` : "Fixed amount"),
  },
  { id: "total", header: "Called", numeric: true, cell: (c) => formatCents(c.totalCents) },
  { id: "paid", header: "Received", numeric: true, cell: (c) => formatCents(c.paidCents) },
  {
    id: "lines",
    header: "Investors paid",
    numeric: true,
    cell: (c) => `${c.lines.filter((l) => l.status === "paid").length} of ${c.lines.length}`,
    hideOnMobile: true,
  },
];

function NewCallDialog({ fund, open, onClose }: { fund: Fund; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [mode, setMode] = useState<CapitalCallMode>("pct_of_unfunded");
  const [pct, setPct] = useState("");
  const [amount, setAmount] = useState<string | null>("");
  const [due, setDue] = useState(todayIso());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validate = () => {
    const e: Record<string, string> = {};
    if (mode === "pct_of_unfunded" && !percentToFraction(pct, { min: 0, max: 100 }))
      e.pct = "Enter a percentage between 0 and 100.";
    if (mode === "fixed_amount" && (!amount || amount === "0")) e.amount = "Enter the total amount to call.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) e.due = "Choose a due date.";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title="New capital call"
      description={`Calls are allocated across ${fund.name} positions in proportion to unfunded commitments. It starts as a draft you can review.`}
      confirmLabel="Create draft"
      validate={validate}
      onConfirm={async () => {
        const body =
          mode === "pct_of_unfunded"
            ? { mode, pct: percentToFraction(pct, { min: 0, max: 100 })!, dueDate: due }
            : { mode, totalCents: amount!, dueDate: due };
        const { capitalCall } = await capitalCallsApi.create(fund.id, body);
        router.push(`/app/capital-calls/${capitalCall.id}`);
      }}
    >
      <Select
        label="Basis"
        value={mode}
        onChange={(e) => setMode(e.target.value as CapitalCallMode)}
        options={[
          { value: "pct_of_unfunded", label: "Percentage of unfunded commitment" },
          { value: "fixed_amount", label: "Fixed total amount" },
        ]}
      />
      {mode === "pct_of_unfunded" ? (
        <Input
          label="Percentage to call"
          hint="For example 25 calls a quarter of each investor's unfunded commitment."
          inputMode="decimal"
          value={pct}
          onChange={(e) => setPct(e.target.value)}
          error={errors.pct}
        />
      ) : (
        <MoneyInput
          label="Total amount"
          valueCents={amount ?? undefined}
          onChangeCents={setAmount}
          error={errors.amount}
        />
      )}
      <Input
        label="Due date"
        type="date"
        value={due}
        onChange={(e) => setDue(e.target.value)}
        error={errors.due}
      />
    </ConfirmDialog>
  );
}

function CallsForFund({ fund }: { fund: Fund }) {
  const calls = useQuery((s) => capitalCallsApi.listForFund(fund.id, s), [fund.id]);
  const [creating, setCreating] = useState(false);
  return (
    <section aria-labelledby="calls-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="calls-h" className="text-lg font-semibold">
          Capital calls
        </h2>
        <Button onClick={() => setCreating(true)}>New capital call</Button>
      </div>
      <QueryView query={calls} what="Capital calls">
        {(d) => (
          <ResponsiveTable
            caption={`Capital calls for ${fund.name}`}
            columns={columns}
            rows={d.items}
            rowKey={(c) => c.id}
            rowHref={(c) => `/app/capital-calls/${c.id}`}
            empty={
              <EmptyState
                title="No capital calls yet"
                description="Create a call to request committed capital from investors in this fund."
              />
            }
          />
        )}
      </QueryView>
      {creating ? <NewCallDialog fund={fund} open={creating} onClose={() => setCreating(false)} /> : null}
    </section>
  );
}

export function CapitalCallsPage() {
  return <FundScope>{(fund) => <CallsForFund key={fund.id} fund={fund} />}</FundScope>;
}
