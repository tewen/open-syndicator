// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { ErrorPanel, LoadingBlocks } from "@/components/data/QueryView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { StatTile } from "@/components/ui/StatTile";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import {
  errorMessage,
  fundsApi,
  isApiError,
  k1Api,
  putToSignedUrl,
  type K1BatchItem,
  type K1FormType,
} from "@/lib/api";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

const MAX_ZIP_BYTES = 500 * 1024 * 1024;

export function K1Upload() {
  const router = useRouter();
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [fundId, setFundId] = useState("");
  const [taxYear, setTaxYear] = useState(String(new Date().getFullYear() - 1));
  const [formType, setFormType] = useState<K1FormType>("k1");
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);

  const fund = fundId || funds.data?.items[0]?.id || "";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!fund) errs.fund = "Choose a fund.";
    if (!/^(19|20|21)\d{2}$/.test(taxYear)) errs.taxYear = "Enter a four-digit year.";
    if (!file) errs.file = "Choose a ZIP file of PDFs.";
    else if (!/\.zip$/i.test(file.name)) errs.file = "Upload a .zip file containing one PDF per investor.";
    else if (file.size > MAX_ZIP_BYTES) errs.file = "The file is too large.";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setError(null);
    try {
      setStep("Creating the batch…");
      const b = await k1Api.create({ fundId: fund, taxYear: Number(taxYear), formType });
      setStep("Uploading the ZIP file…");
      await putToSignedUrl(b.uploadUrl, file!, "application/zip");
      setStep("Starting matching…");
      await k1Api.process(b.batchId);
      router.push(`/app/documents/k1/${b.batchId}`);
    } catch (err) {
      setStep(null);
      if (!(isApiError(err) && err.redirecting)) setError(errorMessage(err));
    }
  };

  if (funds.status === "error" && !funds.data)
    return <ErrorPanel what="Funds" message={funds.error} onRetry={funds.reload} />;
  if (!funds.data) return <LoadingBlocks rows={3} />;
  if (funds.data.items.length === 0)
    return <EmptyState title="No funds yet" description="Create a fund before uploading tax forms." />;

  return (
    <Card className="max-w-2xl">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error ? <FormAlert>{error}</FormAlert> : null}
        <p className="text-fg-muted">
          Upload a ZIP file with one PDF per investor. Each file is matched to an investing entity by tax ID
          and name. You review uncertain matches before anything is published.
        </p>
        <Select
          label="Fund"
          value={fund}
          onChange={(e) => setFundId(e.target.value)}
          options={funds.data.items.map((f) => ({ value: f.id, label: f.name }))}
          error={errors.fund}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Tax year"
            inputMode="numeric"
            maxLength={4}
            value={taxYear}
            onChange={(e) => setTaxYear(e.target.value)}
            error={errors.taxYear}
          />
          <Select
            label="Form"
            value={formType}
            onChange={(e) => setFormType(e.target.value as K1FormType)}
            options={[
              { value: "k1", label: "Schedule K-1" },
              { value: "1099", label: "Form 1099" },
              { value: "t5013", label: "T5013" },
            ]}
          />
        </div>
        <FileInput
          label="ZIP file"
          accept=".zip,application/zip"
          error={errors.file}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        {step ? (
          <p role="status" className="text-sm text-fg-muted">
            {step}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" loading={step !== null} loadingLabel="Uploading">
            Upload and match
          </Button>
        </div>
      </form>
    </Card>
  );
}

const REASON: Record<string, string> = {
  tax_id: "tax ID",
  name: "name",
  "masked_tax_id+name": "last 4 of tax ID and name",
  filename: "file name",
};

function ReviewItem({
  item,
  names,
  options,
  onResolve,
  editable,
}: {
  item: K1BatchItem;
  names: Map<string, string>;
  options: Array<{ value: string; label: string }>;
  onResolve: (entityId: string | null) => Promise<void>;
  editable: boolean;
}) {
  const candidates = [...(item.candidates ?? [])].sort((a, b) => b.confidence - a.confidence);
  const [choice, setChoice] = useState(item.entity_id ?? candidates[0]?.entityId ?? "");
  const [busy, setBusy] = useState<"assign" | "skip" | null>(null);
  const [error, setError] = useState<string>();
  const run = async (kind: "assign" | "skip") => {
    if (kind === "assign" && !choice) {
      setError("Choose an investing entity.");
      return;
    }
    setBusy(kind);
    setError(undefined);
    try {
      await onResolve(kind === "assign" ? choice : null);
    } catch (err) {
      if (!(isApiError(err) && err.redirecting)) setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const ordered = [
    ...candidates.map((c) => ({
      value: c.entityId,
      label: `${names.get(c.entityId) ?? "Unknown entity"} (matched on ${REASON[c.reason] ?? c.reason}, ${Math.round(c.confidence * 100)}%)`,
    })),
    ...options.filter((o) => !candidates.some((c) => c.entityId === o.value)),
  ];
  return (
    <li className="rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 font-mono text-sm break-all">{item.filename}</p>
        <StatusFor status={item.match_status} />
      </div>
      {item.legal_name ? <p className="mt-1 text-sm text-fg-muted">Assigned to {item.legal_name}</p> : null}
      {item.match_status === "rejected" ? (
        <p className="mt-1 text-sm text-danger">
          This file failed the malware scan. It wasn&apos;t stored and can&apos;t be assigned.
        </p>
      ) : null}
      {editable && item.match_status !== "rejected" ? (
        <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end">
          <Select
            label={`Investing entity for ${item.filename}`}
            className="flex-1"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            placeholder="Choose an entity"
            options={ordered}
            error={error}
          />
          <div className="flex gap-2">
            <Button onClick={() => run("assign")} loading={busy === "assign"} disabled={busy === "skip"}>
              Assign
            </Button>
            <Button
              variant="secondary"
              onClick={() => run("skip")}
              loading={busy === "skip"}
              disabled={busy === "assign"}
            >
              Skip
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function K1Review({ id }: { id: string }) {
  const toast = useToast();
  const batch = useQuery((s) => k1Api.get(id, s), [id]);
  const fundId = batch.data?.batch.fund_id;
  const cap = useQuery(fundId ? (s) => fundsApi.capTable(fundId, s) : null, [fundId]);
  const [publishing, setPublishing] = useState(false);
  const status = batch.data?.batch.status;

  // Poll while the worker is matching.
  useEffect(() => {
    if (status !== "queued" && status !== "processing" && status !== "awaiting_upload") return;
    const t = window.setTimeout(batch.reload, 2500);
    return () => window.clearTimeout(t);
  }, [status, batch.reload, batch.data]);

  const names = useMemo(
    () => new Map((cap.data?.positions ?? []).map((p) => [p.entityId, p.legalName])),
    [cap.data],
  );
  const options = useMemo(
    () =>
      [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
    [names],
  );

  if (batch.status === "error" && !batch.data)
    return <ErrorPanel what="This batch" message={batch.error} onRetry={batch.reload} />;
  if (!batch.data) return <LoadingBlocks label="Loading batch" />;
  const b = batch.data;
  const meta = b.batch;
  const editable = meta.status === "review";
  const needsReview = [...b.ambiguous, ...b.unmatched];

  const resolve = async (item: K1BatchItem, entityId: string | null) => {
    await k1Api.resolve(id, item.id, entityId);
    toast.show({ title: entityId ? "Assigned" : "Skipped", tone: "success" });
    batch.reload();
  };

  const list = (items: K1BatchItem[], empty: string) =>
    items.length === 0 ? (
      <p className="text-fg-muted">{empty}</p>
    ) : (
      <ul className="flex flex-col gap-3">
        {items.map((it) => (
          <ReviewItem
            key={it.id}
            item={it}
            names={names}
            options={options}
            editable={editable}
            onResolve={(e) => resolve(it, e)}
          />
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {meta.form_type === "k1" ? "K-1" : meta.form_type.toUpperCase()} batch for {meta.tax_year}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-fg-muted">
            <StatusFor status={meta.status} />
            {cap.data ? <span>{cap.data.fund.name}</span> : null}
          </p>
        </div>
        {editable ? (
          <Button onClick={() => setPublishing(true)} disabled={b.matched.length === 0}>
            Publish matched forms
          </Button>
        ) : null}
      </div>

      {meta.status === "failed" ? (
        <FormAlert>
          Processing failed: {meta.error ?? "unknown error"}. Create a new batch to try again.
        </FormAlert>
      ) : null}
      {meta.status === "queued" || meta.status === "processing" || meta.status === "awaiting_upload" ? (
        <Card>
          <p role="status" className="font-medium">
            Matching files…{" "}
            {meta.progress_total ? (
              <span className="num">
                {meta.progress_done ?? 0} of {meta.progress_total}
              </span>
            ) : null}
          </p>
          <progress
            className="mt-3 h-2 w-full accent-[var(--os-brand)]"
            max={meta.progress_total ?? 1}
            value={meta.progress_done ?? 0}
            aria-label="Matching progress"
          />
          <p className="mt-2 text-sm text-fg-muted">This page updates automatically.</p>
        </Card>
      ) : null}

      {meta.status === "review" || meta.status === "published" ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Matched" value={String(b.matched.length)} />
            <StatTile
              label="Needs review"
              value={String(needsReview.length)}
              sublabelTone={needsReview.length ? "warning" : "success"}
              sublabel={needsReview.length ? "Resolve or skip" : "All resolved"}
            />
            <StatTile label="Skipped" value={String(b.skipped.length)} />
            <StatTile label="Published" value={String(b.matched.filter((m) => m.document_id).length)} />
          </div>
          <Tabs
            label="Batch items"
            tabs={[
              {
                id: "review",
                label: "Needs review",
                count: needsReview.length,
                content: list(needsReview, "Nothing needs review."),
              },
              {
                id: "matched",
                label: "Matched",
                count: b.matched.length,
                content: list(b.matched, "No files are matched yet."),
              },
              {
                id: "skipped",
                label: "Skipped",
                count: b.skipped.length,
                content: list(b.skipped, "No files were skipped."),
              },
            ]}
          />
        </>
      ) : null}

      <ConfirmDialog
        open={publishing}
        onClose={() => setPublishing(false)}
        title="Publish matched forms"
        description={`${b.matched.filter((m) => !m.document_id).length} forms will be published to investors and their owners notified. ${needsReview.length ? `${needsReview.length} unresolved files will be left out.` : ""} A corrected form replaces the earlier one for the same year.`}
        confirmLabel="Publish"
        onConfirm={async () => {
          const r = await k1Api.publish(id);
          toast.show({
            title: `Published ${r.published} forms`,
            description: r.superseded ? `${r.superseded} earlier forms were replaced.` : undefined,
            tone: "success",
          });
          batch.reload();
        }}
      />
      {meta.status === "published" ? <Badge tone="success">Published</Badge> : null}
    </div>
  );
}
