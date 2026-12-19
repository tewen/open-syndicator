// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import {
  distributionsApi,
  errorMessage,
  fundsApi,
  isApiError,
  type CapTableClass,
  type TierType,
  type WaterfallPlan,
  type WaterfallTier,
} from "@/lib/api";
import { fractionToPercentInput, percentToFraction, roundDecimal } from "@/lib/decimal";
import { useQuery } from "@/lib/use-query";
import { TIER_LABEL } from "./tierLabels";

const EDITABLE_TYPES: TierType[] = [
  "return_of_capital",
  "preferred_return",
  "catch_up",
  "split",
  "irr_hurdle",
  "multiple_hurdle",
  "pro_rata",
  "mgmt_fee",
];

/** Editable form state for a tier: percentages as typed ("8"), money as cents strings. */
interface TierDraft {
  key: number;
  id: string;
  type: TierType;
  classes: string[];
  rate: string; // percent, or a multiple for multiple_hurdle
  gpShare: string; // percent
  targetGpShare: string; // percent
  compounding: "" | "none" | "monthly" | "quarterly" | "annual";
  compoundingAnchor: "anniversary" | "calendar";
  allocationMode: "" | "individual" | "pro_rata";
  dayCount: "" | "act365" | "act360" | "30_360" | "actact";
  startDate: string;
  weightBy: "" | "contributed" | "units";
  feeCents: string | null;
  feeFromDate: string;
  capCents: string | null;
  /** Fields this editor doesn't expose, preserved when copying a plan. */
  passthrough: Partial<WaterfallTier>;
}

let nextKey = 1;

/** Tiers whose cash can go to each investor up to their own need, or pro rata. */
const hasAllocationMode = (t: TierType) =>
  t === "return_of_capital" || t === "preferred_return" || t === "irr_hurdle" || t === "multiple_hurdle";

/** Default for new tiers: individual for return of capital and pref, pro rata for profit hurdles. */
function defaultAllocation(t: TierType): TierDraft["allocationMode"] {
  if (!hasAllocationMode(t)) return "";
  return t === "return_of_capital" || t === "preferred_return" ? "individual" : "pro_rata";
}

function newTier(type: TierType, classIds: string[]): TierDraft {
  return {
    key: nextKey++,
    id: "",
    type,
    classes: classIds,
    rate: "",
    gpShare: "",
    targetGpShare: "",
    compounding: "",
    compoundingAnchor: "anniversary",
    allocationMode: defaultAllocation(type),
    dayCount: "",
    startDate: "",
    weightBy: "",
    feeCents: "",
    feeFromDate: "",
    capCents: "",
    passthrough: {},
  };
}

function fromTier(t: WaterfallTier): TierDraft {
  const {
    id,
    type,
    classes,
    rate,
    gpShare,
    targetGpShare,
    compounding,
    compoundingAnchor,
    allocationMode,
    dayCount,
    startDate,
    weightBy,
    feeCents,
    feeFromDate,
    capCents,
    ...rest
  } = t;
  return {
    key: nextKey++,
    id,
    type,
    classes,
    rate: type === "multiple_hurdle" ? (rate ?? "") : fractionToPercentInput(rate),
    gpShare: fractionToPercentInput(gpShare),
    targetGpShare: fractionToPercentInput(targetGpShare),
    compounding: compounding ?? "",
    compoundingAnchor: compoundingAnchor ?? "anniversary",
    // A saved tier without a mode runs pro rata in the engine; show (and re-save) that explicitly.
    allocationMode: hasAllocationMode(type) ? (allocationMode ?? "pro_rata") : "",
    dayCount: dayCount ?? "",
    startDate: startDate ?? "",
    weightBy: weightBy ?? "",
    feeCents: feeCents ?? "",
    feeFromDate: feeFromDate ?? "",
    capCents: capCents ?? "",
    passthrough: rest,
  };
}

const needs = {
  rate: (t: TierType) => t === "preferred_return" || t === "irr_hurdle" || t === "multiple_hurdle",
  gpShare: (t: TierType) =>
    t === "split" || t === "irr_hurdle" || t === "multiple_hurdle" || t === "catch_up",
  targetGpShare: (t: TierType) => t === "catch_up",
  prefOptions: (t: TierType) => t === "preferred_return",
  weightBy: (t: TierType) => t === "pro_rata" || t === "return_of_capital",
  fee: (t: TierType) => t === "mgmt_fee",
};

function autoId(t: TierDraft, index: number): string {
  return t.id.trim() || `${t.type.replace(/_/g, "-")}-${index + 1}`;
}

/** Validate drafts and build API tiers. Returns per-tier error maps when invalid. */
function buildTiers(drafts: TierDraft[]): {
  tiers?: WaterfallTier[];
  errors: Record<number, Record<string, string>>;
} {
  const errors: Record<number, Record<string, string>> = {};
  const tiers: WaterfallTier[] = [];
  const seen = new Set<string>();
  drafts.forEach((d, i) => {
    const e: Record<string, string> = {};
    const id = autoId(d, i);
    if (!/^[a-z0-9_-]{1,40}$/i.test(id)) e.id = "Use up to 40 letters, numbers, hyphens or underscores.";
    else if (seen.has(id)) e.id = "Each tier needs a unique ID.";
    seen.add(id);
    if (d.classes.length === 0) e.classes = "Choose at least one class.";
    const tier: WaterfallTier = { ...d.passthrough, id, type: d.type, classes: d.classes };
    const pct = (field: "rate" | "gpShare" | "targetGpShare", label: string, required: boolean) => {
      const raw = d[field].trim();
      if (!raw) {
        if (required) e[field] = `Enter the ${label}.`;
        return;
      }
      const f = percentToFraction(raw, { min: 0, max: field === "rate" ? 9999 : 100 });
      if (f === null) e[field] = `Enter the ${label} as a percentage, for example 8 or 8.5.`;
      else tier[field] = f;
    };
    if (needs.rate(d.type)) {
      if (d.type === "multiple_hurdle") {
        const r = roundDecimal(d.rate.trim(), 8);
        if (!d.rate.trim() || r === null || !/^\d{1,4}(\.\d{1,8})?$/.test(d.rate.trim()))
          e.rate = "Enter the multiple, for example 1.5.";
        else tier.rate = d.rate.trim();
      } else pct("rate", d.type === "irr_hurdle" ? "IRR hurdle" : "preferred return rate", true);
    }
    if (needs.gpShare(d.type)) pct("gpShare", "GP share", d.type !== "catch_up");
    if (needs.targetGpShare(d.type)) pct("targetGpShare", "target GP share", true);
    if (needs.prefOptions(d.type)) {
      if (d.compounding) tier.compounding = d.compounding;
      if (d.compounding && d.compounding !== "none" && d.compoundingAnchor === "calendar")
        tier.compoundingAnchor = "calendar";
      if (d.dayCount) tier.dayCount = d.dayCount;
      if (d.startDate) tier.startDate = d.startDate;
    }
    if (hasAllocationMode(d.type) && d.allocationMode) tier.allocationMode = d.allocationMode;
    if (needs.weightBy(d.type) && d.allocationMode !== "individual" && d.weightBy) tier.weightBy = d.weightBy;
    if (needs.fee(d.type)) {
      if (!d.feeCents) e.feeCents = "Enter the fee amount.";
      else tier.feeCents = d.feeCents;
      if (d.feeFromDate) tier.feeFromDate = d.feeFromDate;
    }
    if (d.capCents === null) e.capCents = "Enter a dollar amount or leave it blank.";
    else if (d.capCents) tier.capCents = d.capCents;
    if (Object.keys(e).length) errors[i] = e;
    tiers.push(tier);
  });
  return Object.keys(errors).length ? { errors } : { tiers, errors };
}

function TierEditor({
  tier,
  index,
  count,
  classes,
  errors,
  onChange,
  onMove,
  onRemove,
}: {
  tier: TierDraft;
  index: number;
  count: number;
  classes: CapTableClass[];
  errors: Record<string, string> | undefined;
  onChange: (t: TierDraft) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  const groupId = useId();
  const set = <K extends keyof TierDraft>(k: K, v: TierDraft[K]) => onChange({ ...tier, [k]: v });
  const custom = tier.type === "custom";
  return (
    <li className="rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          <span className="num mr-2 inline-flex size-7 items-center justify-center rounded-full bg-brand-soft text-sm text-brand-text">
            {index + 1}
          </span>
          {TIER_LABEL[tier.type]}
        </h3>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label={`Move tier ${index + 1} up`}
          >
            ↑
          </Button>
          <Button
            variant="ghost"
            onClick={() => onMove(1)}
            disabled={index === count - 1}
            aria-label={`Move tier ${index + 1} down`}
          >
            ↓
          </Button>
          <Button
            variant="ghost"
            className="text-danger"
            onClick={onRemove}
            disabled={count === 1}
            aria-label={`Remove tier ${index + 1}`}
          >
            Remove
          </Button>
        </div>
      </div>
      {custom ? (
        <p className="mt-3 text-sm text-fg-muted">
          This custom tier is kept as is. It can&apos;t be edited here.
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <Select
            label="Tier type"
            value={tier.type}
            onChange={(e) => {
              const type = e.target.value as TierType;
              onChange({ ...tier, type, allocationMode: defaultAllocation(type) });
            }}
            options={EDITABLE_TYPES.map((t) => ({ value: t, label: TIER_LABEL[t] }))}
          />
          <Input
            label="Tier ID"
            optional
            hint={`Used in reports. Default: ${autoId({ ...tier, id: "" }, index)}`}
            value={tier.id}
            onChange={(e) => set("id", e.target.value)}
            error={errors?.id}
            maxLength={40}
          />
          <fieldset
            className="md:col-span-2"
            aria-describedby={errors?.classes ? `${groupId}-err` : undefined}
          >
            <legend className="mb-1 text-sm font-medium">Classes in this tier</legend>
            <div className="flex flex-wrap gap-x-6">
              {classes.map((c) => (
                <Checkbox
                  key={c.id}
                  label={c.name}
                  checked={tier.classes.includes(c.id)}
                  onChange={(e) =>
                    set(
                      "classes",
                      e.target.checked ? [...tier.classes, c.id] : tier.classes.filter((x) => x !== c.id),
                    )
                  }
                />
              ))}
            </div>
            {errors?.classes ? (
              <p id={`${groupId}-err`} className="mt-1 text-sm font-medium text-danger">
                {errors.classes}
              </p>
            ) : null}
          </fieldset>
          {needs.rate(tier.type) ? (
            <Input
              label={
                tier.type === "multiple_hurdle"
                  ? "Equity multiple hurdle"
                  : tier.type === "irr_hurdle"
                    ? "IRR hurdle (%)"
                    : "Preferred return (% per year)"
              }
              inputMode="decimal"
              value={tier.rate}
              onChange={(e) => set("rate", e.target.value)}
              error={errors?.rate}
              hint={tier.type === "multiple_hurdle" ? "For example 1.5 for 1.5x." : undefined}
            />
          ) : null}
          {needs.gpShare(tier.type) ? (
            <Input
              label="GP share (%)"
              optional={tier.type === "catch_up"}
              inputMode="decimal"
              value={tier.gpShare}
              onChange={(e) => set("gpShare", e.target.value)}
              error={errors?.gpShare}
              hint={
                tier.type === "catch_up"
                  ? "Share of this tier paid to the GP. Defaults to 100."
                  : "The rest goes to investors."
              }
            />
          ) : null}
          {needs.targetGpShare(tier.type) ? (
            <Input
              label="Target GP share of profits (%)"
              inputMode="decimal"
              value={tier.targetGpShare}
              onChange={(e) => set("targetGpShare", e.target.value)}
              error={errors?.targetGpShare}
            />
          ) : null}
          {needs.prefOptions(tier.type) ? (
            <>
              <Select
                label="Compounding"
                value={tier.compounding}
                onChange={(e) => set("compounding", e.target.value as TierDraft["compounding"])}
                placeholder="Plan default"
                options={[
                  { value: "none", label: "None (simple)" },
                  { value: "monthly", label: "Monthly" },
                  { value: "quarterly", label: "Quarterly" },
                  { value: "annual", label: "Annual" },
                ]}
              />
              {tier.compounding && tier.compounding !== "none" ? (
                <Select
                  label="Compounding dates"
                  value={tier.compoundingAnchor}
                  onChange={(e) => set("compoundingAnchor", e.target.value as TierDraft["compoundingAnchor"])}
                  options={[
                    { value: "anniversary", label: "Anniversaries of the first contribution" },
                    { value: "calendar", label: "Calendar month, quarter or year ends" },
                  ]}
                />
              ) : null}
              <Select
                label="Day count"
                value={tier.dayCount}
                onChange={(e) => set("dayCount", e.target.value as TierDraft["dayCount"])}
                placeholder="Plan default"
                options={[
                  { value: "act365", label: "Actual/365" },
                  { value: "act360", label: "Actual/360" },
                  { value: "30_360", label: "30/360" },
                  { value: "actact", label: "Actual/Actual" },
                ]}
              />
              <Input
                label="Accrual start date"
                optional
                type="date"
                value={tier.startDate}
                onChange={(e) => set("startDate", e.target.value)}
              />
            </>
          ) : null}
          {hasAllocationMode(tier.type) ? (
            <Select
              label="Allocation"
              value={tier.allocationMode}
              onChange={(e) => set("allocationMode", e.target.value as TierDraft["allocationMode"])}
              hint={
                tier.allocationMode === "individual"
                  ? "Each investor is paid up to their own amount owed."
                  : "Split across investors by capital or units, even if their amounts owed differ."
              }
              options={[
                { value: "individual", label: "Each investor individually" },
                { value: "pro_rata", label: "Pro rata" },
              ]}
            />
          ) : null}
          {needs.weightBy(tier.type) && tier.allocationMode !== "individual" ? (
            <Select
              label="Weight by"
              value={tier.weightBy}
              onChange={(e) => set("weightBy", e.target.value as TierDraft["weightBy"])}
              placeholder="Plan default"
              options={[
                { value: "contributed", label: "Capital contributed" },
                { value: "units", label: "Units held" },
              ]}
            />
          ) : null}
          {needs.fee(tier.type) ? (
            <>
              <MoneyInput
                label="Fee amount"
                valueCents={tier.feeCents ?? undefined}
                onChangeCents={(v) => set("feeCents", v)}
                error={errors?.feeCents}
              />
              <Input
                label="Fee accrues from"
                optional
                type="date"
                value={tier.feeFromDate}
                onChange={(e) => set("feeFromDate", e.target.value)}
              />
            </>
          ) : null}
          <MoneyInput
            label="Tier cap"
            optional
            hint="Maximum this tier can pay in total. Leave blank for no cap."
            valueCents={tier.capCents ?? undefined}
            onChangeCents={(v) => set("capCents", v)}
            error={errors?.capCents}
          />
        </div>
      )}
    </li>
  );
}

function Editor({
  fundId,
  classes,
  source,
}: {
  fundId: string;
  classes: CapTableClass[];
  source: WaterfallPlan | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const allClasses = classes.map((c) => c.id);
  const [name, setName] = useState(source ? `${source.name} (copy)` : "");
  const [tiers, setTiers] = useState<TierDraft[]>(() =>
    source
      ? source.tiers.map(fromTier)
      : [
          newTier("return_of_capital", allClasses),
          newTier("preferred_return", allClasses),
          newTier("split", allClasses),
        ],
  );
  const [errors, setErrors] = useState<Record<number, Record<string, string>>>({});
  const [nameError, setNameError] = useState<string>();
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addType, setAddType] = useState<TierType>("split");

  const last = tiers[tiers.length - 1];
  const endsOpen = last && (last.type === "split" || last.type === "pro_rata");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setNameError(name.trim() ? undefined : "Name the plan.");
    const built = buildTiers(tiers);
    setErrors(built.errors);
    if (!name.trim() || !built.tiers) {
      setFormError("Please fix the highlighted fields.");
      return;
    }
    setBusy(true);
    try {
      const { plan } = await distributionsApi.createPlan(fundId, { name: name.trim(), tiers: built.tiers });
      toast.show({ title: `Saved plan version ${plan.version}`, tone: "success" });
      router.push(`/app/distributions?fund=${fundId}`);
    } catch (err) {
      setBusy(false);
      if (!(isApiError(err) && err.redirecting)) setFormError(errorMessage(err));
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <Card>
        <Input
          label="Plan name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={nameError}
          maxLength={100}
        />
        <p className="mt-3 text-sm text-fg-muted">
          Saving creates a new version. Versions already used by a distribution can&apos;t change. Tiers pay
          in order, top to bottom.
        </p>
      </Card>
      <ol className="flex flex-col gap-3" aria-label="Tiers">
        {tiers.map((t, i) => (
          <TierEditor
            key={t.key}
            tier={t}
            index={i}
            count={tiers.length}
            classes={classes}
            errors={errors[i]}
            onChange={(nt) => setTiers((ts) => ts.map((x) => (x.key === t.key ? nt : x)))}
            onRemove={() => setTiers((ts) => ts.filter((x) => x.key !== t.key))}
            onMove={(dir) =>
              setTiers((ts) => {
                const copy = [...ts];
                const j = i + dir;
                const a = copy[i];
                const b = copy[j];
                if (!a || !b) return ts;
                copy[i] = b;
                copy[j] = a;
                return copy;
              })
            }
          />
        ))}
      </ol>
      {!endsOpen ? (
        <p className="rounded-lg bg-warning-soft px-4 py-3 text-sm text-warning">
          The last tier should be a profit split or pro rata tier so that every dollar is allocated.
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Select
          label="Tier type to add"
          className="sm:w-64"
          value={addType}
          onChange={(e) => setAddType(e.target.value as TierType)}
          options={EDITABLE_TYPES.map((t) => ({ value: t, label: TIER_LABEL[t] }))}
        />
        <Button
          variant="secondary"
          onClick={() => setTiers((ts) => [...ts, newTier(addType, allClasses)])}
          disabled={tiers.length >= 20}
        >
          Add tier
        </Button>
      </div>
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={() => router.back()}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} loadingLabel="Saving plan">
          Save plan
        </Button>
      </div>
    </form>
  );
}

/** Waterfall plan editor: loads the fund's classes (and an optional plan to copy from ?from=). */
export function WaterfallEditor({ fundId }: { fundId: string }) {
  const [fromId, setFromId] = useState<string | null>(null);
  useEffect(() => setFromId(new URLSearchParams(window.location.search).get("from") ?? ""), []);
  const data = useQuery(
    fromId === null
      ? null
      : async (s) => {
          const [cap, plans] = await Promise.all([
            fundsApi.capTable(fundId, s),
            fromId ? distributionsApi.plans(fundId, s) : Promise.resolve({ items: [] as WaterfallPlan[] }),
          ]);
          return { cap, source: plans.items.find((p) => p.id === fromId) ?? null };
        },
    [fundId, fromId],
  );
  return (
    <QueryView query={data} what="The fund's classes">
      {({ cap, source }) =>
        cap.classes.length === 0 ? (
          <FormAlert>
            Add at least one equity class to {cap.fund.name} before creating a waterfall plan.
          </FormAlert>
        ) : (
          <>
            <p className="mb-4 text-fg-muted">
              Fund: <span className="font-medium text-fg">{cap.fund.name}</span>
            </p>
            <Editor fundId={fundId} classes={cap.classes} source={source} />
          </>
        )
      }
    </QueryView>
  );
}
