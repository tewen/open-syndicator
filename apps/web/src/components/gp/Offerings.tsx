// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Markdown } from "@/components/ui/Markdown";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { StatTile } from "@/components/ui/StatTile";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import {
  errorMessage,
  fundsApi,
  isApiError,
  offeringsApi,
  type Offering,
  type OfferingInput,
  type OfferingPipelineRow,
  type OfferingStatus,
} from "@/lib/api";
import { formatPercent } from "@/lib/decimal";
import { formatDateTime, humanize } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { OfferingSubscriptions } from "./OfferingSubscriptions";
import { PaymentInstructions } from "./PaymentInstructions";
import { StatusFor } from "./status";

const STATUS_OPTIONS: Array<{ value: OfferingStatus; label: string }> = [
  { value: "draft", label: "Draft (only your team can see it)" },
  { value: "private", label: "Private (approved investors only)" },
  { value: "published", label: "Published" },
  { value: "closed", label: "Closed" },
];

const columns: Column<Offering>[] = [
  { id: "name", header: "Offering", primary: true, cell: (o) => o.name },
  { id: "status", header: "Status", cell: (o) => <StatusFor status={o.status} /> },
  {
    id: "target",
    header: "Target raise",
    numeric: true,
    cell: (o) => (o.targetRaiseCents ? formatCents(o.targetRaiseCents) : "—"),
    hideOnMobile: true,
  },
  {
    id: "soft",
    header: "Soft commits",
    numeric: true,
    cell: (o) => (o.stats ? formatCents(o.stats.softCommittedCents) : "—"),
  },
  {
    id: "hard",
    header: "Committed",
    numeric: true,
    cell: (o) => (o.stats ? formatCents(o.stats.hardCommittedCents) : "—"),
  },
];

export function OfferingsList() {
  const list = useQuery((s) => offeringsApi.list(s), []);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <ButtonLink href="/app/offerings/new">New offering</ButtonLink>
      </div>
      <QueryView query={list} what="Offerings">
        {(d) => (
          <ResponsiveTable
            caption="Offerings"
            columns={columns}
            rows={d.items}
            rowKey={(o) => o.id}
            rowHref={(o) => `/app/offerings/${o.id}`}
            empty={
              <EmptyState
                title="No offerings yet"
                description="Create an offering to share a deal and collect interest from investors."
              />
            }
          />
        )}
      </QueryView>
    </div>
  );
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function OfferingForm({ existing }: { existing?: Offering }) {
  const router = useRouter();
  const toast = useToast();
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [fundId, setFundId] = useState(existing?.fundId ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [slug, setSlug] = useState(existing?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(!!existing);
  const [summary, setSummary] = useState(existing?.summary ?? "");
  const [body, setBody] = useState(existing?.bodyMarkdown ?? "");
  const [exemption, setExemption] = useState<"506b" | "506c">(existing?.exemption ?? "506b");
  const [status, setStatus] = useState<OfferingStatus>(existing?.status ?? "draft");
  const [min, setMin] = useState<string | null>(existing?.minInvestmentCents ?? "");
  const [target, setTarget] = useState<string | null>(existing?.targetRaiseCents ?? "");
  const [softLimit, setSoftLimit] = useState<string | null>(existing?.softCommitLimitCents ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fund = fundId || funds.data?.items[0]?.id || "";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!fund) errs.fund = "Choose a fund.";
    if (!name.trim()) errs.name = "Enter a name.";
    if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(slug))
      errs.slug = "Use 2 to 81 lowercase letters, numbers and hyphens.";
    if (min === null) errs.min = "Check the amount.";
    if (target === null) errs.target = "Check the amount.";
    if (softLimit === null) errs.softLimit = "Check the amount.";
    if (/<[a-z/!]/i.test(name + summary)) errs.summary = "HTML isn't allowed.";
    setErrors(errs);
    if (Object.keys(errs).length) {
      setFormError("Please fix the highlighted fields.");
      return;
    }
    setFormError(null);
    const input: OfferingInput = {
      fundId: fund,
      slug,
      name: name.trim(),
      summary: summary.trim() || null,
      bodyMarkdown: body.trim() || null,
      exemption,
      status,
      minInvestmentCents: min || null,
      targetRaiseCents: target || null,
      softCommitLimitCents: softLimit || null,
    };
    setBusy(true);
    try {
      if (existing) {
        const { fundId: _f, ...patch } = input;
        void _f;
        await offeringsApi.update(existing.id, patch);
        toast.show({ title: "Offering saved", tone: "success" });
        router.push(`/app/offerings/${existing.id}`);
      } else {
        const { offering } = await offeringsApi.create(input);
        router.push(`/app/offerings/${offering.id}`);
      }
    } catch (err) {
      setBusy(false);
      if (!(isApiError(err) && err.redirecting)) setFormError(errorMessage(err));
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex max-w-3xl flex-col gap-5">
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <Card>
        <div className="flex flex-col gap-4">
          {!existing ? (
            <Select
              label="Fund"
              value={fund}
              onChange={(e) => setFundId(e.target.value)}
              options={(funds.data?.items ?? []).map((f) => ({ value: f.id, label: f.name }))}
              error={errors.fund}
            />
          ) : null}
          <Input
            label="Name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(slugify(e.target.value));
            }}
            error={errors.name}
            maxLength={200}
          />
          <Input
            label="Web address"
            hint="Used in the offering's link."
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase());
            }}
            error={errors.slug}
            maxLength={81}
            autoComplete="off"
          />
          <Textarea
            label="Summary"
            optional
            rows={3}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            error={errors.summary}
            maxLength={2000}
          />
          <Textarea
            label="Details"
            optional
            hint="Markdown formatting is supported. HTML isn't."
            rows={10}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
      </Card>
      <Card title="Terms">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <MoneyInput
            label="Minimum investment"
            optional
            valueCents={min ?? undefined}
            onChangeCents={setMin}
            error={errors.min}
          />
          <MoneyInput
            label="Target raise"
            optional
            valueCents={target ?? undefined}
            onChangeCents={setTarget}
            error={errors.target}
          />
          <MoneyInput
            label="Soft commitment limit"
            optional
            valueCents={softLimit ?? undefined}
            onChangeCents={setSoftLimit}
            error={errors.softLimit}
          />
          <Select
            label="Exemption"
            value={exemption}
            onChange={(e) => setExemption(e.target.value as "506b" | "506c")}
            options={[
              { value: "506b", label: "Rule 506(b)" },
              { value: "506c", label: "Rule 506(c)" },
            ]}
          />
          <Select
            label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as OfferingStatus)}
            options={STATUS_OPTIONS}
            className="md:col-span-2"
          />
        </div>
      </Card>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={() => router.back()}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} loadingLabel="Saving">
          {existing ? "Save offering" : "Create offering"}
        </Button>
      </div>
    </form>
  );
}

const pipelineColumns: Column<OfferingPipelineRow>[] = [
  { id: "name", header: "Contact", primary: true, cell: (r) => `${r.firstName} ${r.lastName}`.trim() },
  { id: "email", header: "Email", cell: (r) => r.email ?? "—", hideOnMobile: true },
  { id: "stage", header: "Stage", cell: (r) => humanize(r.stage) },
  { id: "approved", header: "Approved", cell: (r) => formatDateTime(r.approvedAt), hideOnMobile: true },
];

export function OfferingDetail({ id }: { id: string }) {
  const q = useQuery((s) => offeringsApi.get(id, s), [id]);
  const toast = useToast();
  const [statusOpen, setStatusOpen] = useState(false);
  const [nextStatus, setNextStatus] = useState<OfferingStatus>("published");
  return (
    <QueryView query={q} what="This offering">
      {({ offering: o, stats, pipeline }) => (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{o.name}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-fg-muted">
                <StatusFor status={o.status} />
                <span>Rule {o.exemption === "506c" ? "506(c)" : "506(b)"}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setNextStatus(o.status === "published" ? "closed" : "published");
                  setStatusOpen(true);
                }}
              >
                Change status
              </Button>
              <ButtonLink href={`/app/offerings/${o.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label="Target raise"
              value={o.targetRaiseCents ? formatCents(o.targetRaiseCents) : "—"}
            />
            <StatTile
              label="Soft commitments"
              value={formatCents(stats.softCommittedCents)}
              sublabel={`${stats.softCommitCount} investors`}
            />
            <StatTile label="Committed" value={formatCents(stats.hardCommittedCents)} />
            <StatTile label="Soft to committed" value={formatPercent(stats.softConversionRate, 0)} />
          </div>
          {o.summary || o.bodyMarkdown ? (
            <Card title="Overview">
              {o.summary ? <p className="mb-3">{o.summary}</p> : null}
              {o.bodyMarkdown ? <Markdown source={o.bodyMarkdown} headingOffset={2} /> : null}
            </Card>
          ) : null}
          <ResponsiveTable
            caption="Pipeline"
            captionVisible
            columns={pipelineColumns}
            rows={pipeline}
            rowKey={(r) => r.contactId}
            empty={
              <EmptyState
                title="No interest yet"
                description="Contacts who view or request access to this offering appear here."
              />
            }
          />
          <PaymentInstructions offering={o} onSaved={q.reload} />
          <OfferingSubscriptions offeringId={o.id} />
          <ConfirmDialog
            open={statusOpen}
            onClose={() => setStatusOpen(false)}
            title="Change status"
            confirmLabel="Save status"
            onConfirm={async () => {
              await offeringsApi.update(o.id, { status: nextStatus });
              toast.show({ title: "Status updated", tone: "success" });
              q.reload();
            }}
          >
            <Select
              label="Status"
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as OfferingStatus)}
              options={STATUS_OPTIONS}
            />
          </ConfirmDialog>
        </div>
      )}
    </QueryView>
  );
}

export function EditOffering({ id }: { id: string }) {
  const q = useQuery((s) => offeringsApi.get(id, s), [id]);
  return (
    <QueryView query={q} what="This offering">
      {({ offering }) => <OfferingForm existing={offering} />}
    </QueryView>
  );
}
