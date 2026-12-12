// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FundScope } from "@/components/data/FundSelect";
import { QueryView } from "@/components/data/QueryView";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import {
  distributionsApi,
  type Distribution,
  type DistributionClassification,
  type Fund,
  type WaterfallPlan,
} from "@/lib/api";
import { formatDate, humanize, todayIso } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

function NewDistributionDialog({
  fund,
  plans,
  onClose,
}: {
  fund: Fund;
  plans: WaterfallPlan[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState<string | null>("");
  const [clearHurdles, setClearHurdles] = useState(false);
  const [classification, setClassification] = useState<DistributionClassification>("operating");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="New distribution"
      description={`Runs the waterfall for ${fund.name} and creates a draft you can review before confirming.`}
      confirmLabel="Calculate draft"
      validate={() => {
        const e: Record<string, string> = {};
        if (!planId) e.plan = "Choose a waterfall plan.";
        if (!date) e.date = "Choose the distribution date.";
        if (!clearHurdles && (!amount || amount === "0")) e.amount = "Enter the amount to distribute.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const { distribution } = await distributionsApi.create(fund.id, {
          planId,
          date,
          amountCents: clearHurdles ? "clear_hurdles" : amount!,
          classification,
        });
        router.push(`/app/distributions/${distribution.id}`);
      }}
    >
      <Select
        label="Waterfall plan"
        value={planId}
        onChange={(e) => setPlanId(e.target.value)}
        options={plans.map((p) => ({ value: p.id, label: `${p.name} (version ${p.version})` }))}
        error={errors.plan}
      />
      <Input
        label="Distribution date"
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
        error={errors.date}
      />
      <Checkbox
        label="Distribute exactly what clears all hurdles"
        checked={clearHurdles}
        onChange={(e) => setClearHurdles(e.target.checked)}
        hint="Calculates the amount needed to satisfy every hurdle tier as of the date."
      />
      {!clearHurdles ? (
        <MoneyInput
          label="Amount to distribute"
          valueCents={amount ?? undefined}
          onChangeCents={setAmount}
          error={errors.amount}
        />
      ) : null}
      <Select
        label="Classification"
        value={classification}
        onChange={(e) => setClassification(e.target.value as DistributionClassification)}
        options={[
          { value: "operating", label: "Operating cash flow" },
          { value: "capital_event", label: "Capital event (sale or refinance)" },
          { value: "other", label: "Other" },
        ]}
      />
    </ConfirmDialog>
  );
}

const distColumns: Column<Distribution>[] = [
  { id: "date", header: "Date", primary: true, cell: (d) => formatDate(d.date) },
  { id: "status", header: "Status", cell: (d) => <StatusFor status={d.status} /> },
  { id: "class", header: "Classification", cell: (d) => humanize(d.classification) },
  { id: "total", header: "Total", numeric: true, cell: (d) => formatCents(d.totalCents) },
];

function ForFund({ fund }: { fund: Fund }) {
  const plans = useQuery((s) => distributionsApi.plans(fund.id, s), [fund.id]);
  const dists = useQuery((s) => distributionsApi.listForFund(fund.id, s), [fund.id]);
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="dist-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="dist-h" className="text-lg font-semibold">
            Distributions
          </h2>
          <Button onClick={() => setCreating(true)} disabled={!plans.data?.items.length}>
            New distribution
          </Button>
        </div>
        <QueryView query={dists} what="Distributions">
          {(d) =>
            d.unsupported ? (
              <p className="rounded-lg bg-surface-2 px-4 py-3 text-sm text-fg-muted">
                Past distributions can&apos;t be listed yet. New distributions open automatically after you
                create them.
              </p>
            ) : (
              <ResponsiveTable
                caption={`Distributions for ${fund.name}`}
                columns={distColumns}
                rows={d.items}
                rowKey={(x) => x.id}
                rowHref={(x) => `/app/distributions/${x.id}`}
                empty={
                  <EmptyState
                    title="No distributions yet"
                    description="Create a distribution to run the waterfall."
                  />
                }
              />
            )
          }
        </QueryView>
      </section>

      <section aria-labelledby="plans-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="plans-h" className="text-lg font-semibold">
            Waterfall plans
          </h2>
          <ButtonLink href={`/app/funds/${fund.id}/plans/new`} variant="secondary">
            New plan
          </ButtonLink>
        </div>
        <QueryView query={plans} what="Waterfall plans">
          {(d) =>
            d.items.length === 0 ? (
              <EmptyState
                title="No waterfall plans yet"
                description="A plan sets the order and splits used to divide each distribution."
              />
            ) : (
              <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {d.items.map((p) => (
                  <li key={p.id}>
                    <Card
                      headingLevel={3}
                      title={p.name}
                      description={`Version ${p.version} · ${p.tiers.length} tiers`}
                      actions={p.used_at ? <Badge>Used</Badge> : <Badge tone="info">Not used yet</Badge>}
                    >
                      <ol className="list-decimal pl-5 text-sm text-fg-muted">
                        {p.tiers.map((t) => (
                          <li key={t.id}>
                            {humanize(t.type)} <span className="font-mono text-xs">({t.id})</span>
                          </li>
                        ))}
                      </ol>
                      <Link
                        href={`/app/funds/${fund.id}/plans/new?from=${p.id}`}
                        className="mt-2 inline-flex min-h-tap items-center text-sm font-medium"
                      >
                        Copy to a new version
                      </Link>
                    </Card>
                  </li>
                ))}
              </ul>
            )
          }
        </QueryView>
      </section>
      {creating && plans.data ? (
        <NewDistributionDialog fund={fund} plans={plans.data.items} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  );
}

export function DistributionsPage() {
  return <FundScope>{(fund) => <ForFund key={fund.id} fund={fund} />}</FundScope>;
}
