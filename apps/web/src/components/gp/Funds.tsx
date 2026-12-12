// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { Badge } from "@/components/ui/Badge";
import { Button, ButtonLink } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { StatTile } from "@/components/ui/StatTile";
import { useToast } from "@/components/ui/Toast";
import { fundsApi, type CapTable, type CapTablePosition, type Fund, type FundStructure } from "@/lib/api";
import { formatNumber, formatPercent, percentToFraction } from "@/lib/decimal";
import { formatDate, todayIso } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

const STRUCTURE_LABEL: Record<FundStructure, string> = {
  syndication: "Syndication",
  fund: "Fund",
  spv: "SPV",
  fund_of_funds: "Fund of funds",
};

const fundColumns: Column<Fund>[] = [
  { id: "name", header: "Name", primary: true, cell: (f) => f.name },
  { id: "structure", header: "Structure", cell: (f) => STRUCTURE_LABEL[f.structure] ?? f.structure },
  { id: "currency", header: "Currency", cell: (f) => f.currency, hideOnMobile: true },
  { id: "close", header: "Close date", cell: (f) => formatDate(f.close_date) },
];

function NewFundDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [structure, setStructure] = useState<FundStructure>("syndication");
  const [closeDate, setCloseDate] = useState("");
  const [error, setError] = useState<string>();
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="New fund"
      description="Add equity classes after creating the fund."
      confirmLabel="Create fund"
      validate={() => {
        setError(name.trim() ? undefined : "Enter a name.");
        return !!name.trim();
      }}
      onConfirm={async () => {
        const { fund } = await fundsApi.create({
          name: name.trim(),
          structure,
          currency: "USD",
          closeDate: closeDate || null,
        });
        router.push(`/app/funds/${fund.id}`);
      }}
    >
      <Input
        label="Name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={error}
        maxLength={200}
      />
      <Select
        label="Structure"
        value={structure}
        onChange={(e) => setStructure(e.target.value as FundStructure)}
        options={(Object.keys(STRUCTURE_LABEL) as FundStructure[]).map((s) => ({
          value: s,
          label: STRUCTURE_LABEL[s],
        }))}
      />
      <Input
        label="Close date"
        optional
        type="date"
        value={closeDate}
        onChange={(e) => setCloseDate(e.target.value)}
      />
      <p className="text-sm text-fg-muted">Amounts are in US dollars.</p>
    </ConfirmDialog>
  );
}

export function FundsPage() {
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>New fund</Button>
      </div>
      <QueryView query={funds} what="Funds">
        {(d) => (
          <ResponsiveTable
            caption="Funds"
            columns={fundColumns}
            rows={d.items}
            rowKey={(f) => f.id}
            rowHref={(f) => `/app/funds/${f.id}`}
            empty={
              <EmptyState
                title="No funds yet"
                description="Create a fund or syndication to track commitments, capital calls and distributions."
              />
            }
          />
        )}
      </QueryView>
      {creating ? <NewFundDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function NewClassDialog({
  fundId,
  onClose,
  onDone,
}: {
  fundId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState<string | null>("");
  const [ownership, setOwnership] = useState("");
  const [pref, setPref] = useState("");
  const [priority, setPriority] = useState("0");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Add a class"
      confirmLabel="Add class"
      validate={() => {
        const e: Record<string, string> = {};
        if (!name.trim()) e.name = "Enter a name.";
        if (!price) e.price = "Enter the price per unit.";
        if (percentToFraction(ownership, { min: 0, max: 100 }) === null)
          e.ownership = "Enter a percentage between 0 and 100.";
        if (pref && percentToFraction(pref, { min: 0, max: 100 }) === null)
          e.pref = "Enter a percentage between 0 and 100.";
        if (!/^\d{1,3}$/.test(priority) || Number(priority) > 100)
          e.priority = "Enter a whole number from 0 to 100.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        await fundsApi.createClass(fundId, {
          name: name.trim(),
          unitPriceCents: price!,
          classOwnershipPct: percentToFraction(ownership, { min: 0, max: 100 })!,
          prefRate: pref ? percentToFraction(pref, { min: 0, max: 100 }) : null,
          priority: Number(priority),
        });
        onDone();
      }}
    >
      <Input
        label="Class name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.name}
        maxLength={100}
        hint="For example Class A."
      />
      <MoneyInput
        label="Price per unit"
        valueCents={price ?? undefined}
        onChangeCents={setPrice}
        error={errors.price}
      />
      <Input
        label="Share of the project (%)"
        inputMode="decimal"
        value={ownership}
        onChange={(e) => setOwnership(e.target.value)}
        error={errors.ownership}
        hint="The class's share of total project ownership."
      />
      <Input
        label="Preferred return (%)"
        optional
        inputMode="decimal"
        value={pref}
        onChange={(e) => setPref(e.target.value)}
        error={errors.pref}
      />
      <Input
        label="Priority"
        inputMode="numeric"
        value={priority}
        onChange={(e) => setPriority(e.target.value)}
        error={errors.priority}
        hint="Lower numbers are paid first when classes are ranked."
      />
    </ConfirmDialog>
  );
}

function CapTableView({ cap, onAddClass }: { cap: CapTable; onAddClass: () => void }) {
  const className = (id: string) => cap.classes.find((c) => c.id === id)?.name ?? "—";
  const columns: Column<CapTablePosition>[] = [
    { id: "entity", header: "Investing entity", primary: true, cell: (p) => p.legalName },
    { id: "class", header: "Class", cell: (p) => className(p.classId) },
    {
      id: "units",
      header: "Units",
      numeric: true,
      cell: (p) => formatNumber(p.units, 4),
      hideOnMobile: true,
    },
    { id: "commitment", header: "Commitment", numeric: true, cell: (p) => formatCents(p.commitmentCents) },
    {
      id: "contributed",
      header: "Contributed",
      numeric: true,
      cell: (p) => formatCents(p.contributedCents),
      hideOnMobile: true,
    },
    {
      id: "unfunded",
      header: "Unfunded",
      numeric: true,
      cell: (p) => formatCents(p.unfundedCents),
      hideOnMobile: true,
    },
    { id: "own", header: "Project ownership", numeric: true, cell: (p) => p.projectPctDisplay },
  ];
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile
          label="Committed"
          value={formatCents(cap.totals.commitmentCents)}
          sublabel={`${cap.positions.length} positions`}
        />
        <StatTile label="Contributed" value={formatCents(cap.totals.contributedCents)} />
        <StatTile label="Unfunded" value={formatCents(cap.totals.unfundedCents)} />
      </div>
      {!cap.reconciles ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          Ownership doesn&apos;t add up to 100%. Check class shares and units before running calls or
          distributions.
        </p>
      ) : null}
      <section aria-labelledby="classes-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="classes-h" className="text-lg font-semibold">
            Classes
          </h2>
          <Button variant="secondary" onClick={onAddClass}>
            Add class
          </Button>
        </div>
        {cap.classes.length === 0 ? (
          <EmptyState
            title="No classes yet"
            description="Add at least one equity class, for example Class A, before recording positions."
          />
        ) : (
          <ul className="flex flex-wrap gap-2">
            {cap.classes.map((c) => (
              <li key={c.id}>
                <Badge>
                  {c.name}: {formatPercent(c.classOwnershipPct, 2)} at {formatCents(c.unitPriceCents)}/unit
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ResponsiveTable
        caption="Cap table"
        captionVisible
        columns={columns}
        rows={cap.positions}
        rowKey={(p) => p.id}
        empty={
          <EmptyState
            title="No positions yet"
            description="Import positions from a CSV file to fill the cap table."
            action={
              <ButtonLink href="/app/investors/import" variant="secondary">
                Import positions
              </ButtonLink>
            }
          />
        }
      />
    </div>
  );
}

export function FundDetail({ fundId }: { fundId: string }) {
  const toast = useToast();
  const cap = useQuery((s) => fundsApi.capTable(fundId, s), [fundId]);
  const [adding, setAdding] = useState(false);
  return (
    <QueryView query={cap} what="This fund">
      {(c) => (
        <>
          <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{c.fund.name}</h1>
              <p className="mt-1 text-fg-muted">Cap table as of {formatDate(todayIso())}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href={`/app/capital-calls?fund=${fundId}`} variant="secondary">
                Capital calls
              </ButtonLink>
              <ButtonLink href={`/app/distributions?fund=${fundId}`} variant="secondary">
                Distributions
              </ButtonLink>
            </div>
          </div>
          <CapTableView cap={c} onAddClass={() => setAdding(true)} />
          {adding ? (
            <NewClassDialog
              fundId={fundId}
              onClose={() => setAdding(false)}
              onDone={() => {
                toast.show({ title: "Class added", tone: "success" });
                cap.reload();
              }}
            />
          ) : null}
        </>
      )}
    </QueryView>
  );
}
