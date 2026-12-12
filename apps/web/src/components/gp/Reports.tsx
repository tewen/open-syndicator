// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import {
  errorMessage,
  fundsApi,
  isApiError,
  reportsApi,
  saveFile,
  type ReportJob,
  type ReportKind,
  type ReportRequest,
} from "@/lib/api";
import { openSignedUrl } from "@/lib/download";
import { formatDateTime } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

const KINDS: Record<
  ReportKind,
  { label: string; description: string; dates?: boolean; taxPackage?: boolean }
> = {
  cap_table: { label: "Cap table", description: "Ownership by class and investing entity." },
  commitments: {
    label: "Commitments",
    description: "Commitments, contributions and unfunded amounts per position.",
  },
  contributions: {
    label: "Contributions",
    description: "Capital contributions recorded in the ledger.",
    dates: true,
  },
  distributions: { label: "Distributions", description: "Distributions paid to investors.", dates: true },
  investor_list: {
    label: "Investor list",
    description: "Investing entities with contact details and masked tax IDs.",
  },
  tax_package: {
    label: "Tax package",
    description: "Per-investor annual figures for your tax preparer, as a ZIP file.",
    taxPackage: true,
  },
};

const jobColumns = (download: (j: ReportJob) => void, busyId: string | null): Column<ReportJob>[] => [
  {
    id: "kind",
    header: "Report",
    primary: true,
    cell: (j) => `${KINDS[j.kind]?.label ?? j.kind} (${j.format.toUpperCase()})`,
  },
  { id: "requested", header: "Requested", cell: (j) => formatDateTime(j.created_at) },
  { id: "status", header: "Status", cell: (j) => <StatusFor status={j.status} /> },
  {
    id: "rows",
    header: "Rows",
    numeric: true,
    cell: (j) => (j.row_count === null ? "—" : j.row_count.toLocaleString("en-US")),
    hideOnMobile: true,
  },
  {
    id: "dl",
    header: "File",
    cell: (j) =>
      j.status === "done" ? (
        <Button
          variant="secondary"
          onClick={() => download(j)}
          loading={busyId === j.id}
          aria-label={`Download ${KINDS[j.kind]?.label ?? j.kind} report from ${formatDateTime(j.created_at)}`}
        >
          Download
        </Button>
      ) : j.status === "failed" ? (
        <span className="text-sm text-danger">{j.error ?? "Failed"}</span>
      ) : (
        <span className="text-sm text-fg-muted">{j.status === "expired" ? "Expired" : "Preparing…"}</span>
      ),
  },
];

export function ReportsPage() {
  const toast = useToast();
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [jobsVersion, setJobsVersion] = useState(0);
  const jobs = useQuery((s) => reportsApi.jobs(s), [jobsVersion]);
  const [kind, setKind] = useState<ReportKind>("cap_table");
  const [format, setFormat] = useState<"csv" | "xlsx">("xlsx");
  const [fundId, setFundId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [taxYear, setTaxYear] = useState(String(new Date().getFullYear() - 1));
  const [includeTaxIds, setIncludeTaxIds] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const info = KINDS[kind];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (info.taxPackage && !fundId) errs.fund = "The tax package needs a fund.";
    if (info.taxPackage && !/^\d{4}$/.test(taxYear)) errs.taxYear = "Enter a four-digit year.";
    if (info.dates && from && to && from > to) errs.to = "The end date must be on or after the start date.";
    setErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length) return;
    const body: ReportRequest = { kind, format };
    if (fundId) body.fundId = fundId;
    if (info.dates && from) body.from = from;
    if (info.dates && to) body.to = to;
    if (info.taxPackage) {
      body.taxYear = Number(taxYear);
      if (includeTaxIds) body.includeTaxIds = true;
    }
    setBusy(true);
    try {
      const r = await reportsApi.run(body);
      if (r.kind === "file") {
        saveFile(r.file);
        toast.show({
          title: "Report downloaded",
          description: r.rows !== null ? `${r.rows.toLocaleString("en-US")} rows.` : undefined,
          tone: "success",
        });
      } else {
        toast.show({
          title: "Report is being prepared",
          description: `${r.job.rows.toLocaleString("en-US")} rows. Download it from the list below when it's ready.`,
          tone: "neutral",
        });
        setJobsVersion((v) => v + 1);
      }
    } catch (err) {
      if (!(isApiError(err) && err.redirecting)) setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const download = async (j: ReportJob) => {
    setDownloading(j.id);
    try {
      openSignedUrl((await reportsApi.downloadJob(j.id)).url);
    } catch (err) {
      if (!(isApiError(err) && err.redirecting))
        toast.show({ title: "Download failed", description: errorMessage(err), tone: "danger" });
      jobs.reload();
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <Card className="max-w-3xl">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {formError ? <FormAlert>{formError}</FormAlert> : null}
          <Select
            label="Report"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as ReportKind);
              setIncludeTaxIds(false);
              setErrors({});
            }}
            hint={info.description}
            options={(Object.keys(KINDS) as ReportKind[]).map((k) => ({ value: k, label: KINDS[k].label }))}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Select
              label="Fund"
              value={fundId}
              onChange={(e) => setFundId(e.target.value)}
              placeholder={info.taxPackage ? "Choose a fund" : "All funds"}
              options={(funds.data?.items ?? []).map((f) => ({ value: f.id, label: f.name }))}
              error={errors.fund}
            />
            {!info.taxPackage ? (
              <Select
                label="Format"
                value={format}
                onChange={(e) => setFormat(e.target.value as "csv" | "xlsx")}
                options={[
                  { value: "xlsx", label: "Excel (.xlsx)" },
                  { value: "csv", label: "CSV" },
                ]}
              />
            ) : (
              <Input
                label="Tax year"
                inputMode="numeric"
                maxLength={4}
                value={taxYear}
                onChange={(e) => setTaxYear(e.target.value)}
                error={errors.taxYear}
              />
            )}
            {info.dates ? (
              <>
                <Input
                  label="From"
                  optional
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
                <Input
                  label="To"
                  optional
                  type="date"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  error={errors.to}
                />
              </>
            ) : null}
          </div>
          {info.taxPackage ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
              <Checkbox
                label="Include full tax IDs"
                checked={includeTaxIds}
                onChange={(e) => setIncludeTaxIds(e.target.checked)}
                hint="Otherwise only the last 4 digits are shown. Requires permission to reveal tax IDs."
              />
              {includeTaxIds ? (
                <p role="note" className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
                  The file will contain full Social Security and Employer Identification Numbers. Share it
                  only through a secure channel, don&apos;t email it, and delete it when you no longer need
                  it. This export is recorded in the audit log.
                </p>
              ) : null}
            </div>
          ) : null}
          <p className="text-sm text-fg-muted">
            You&apos;ll be asked to confirm your identity. Large reports are prepared in the background.
          </p>
          <div className="flex justify-end">
            <Button type="submit" loading={busy} loadingLabel="Preparing report">
              Download report
            </Button>
          </div>
        </form>
      </Card>

      <section aria-labelledby="jobs-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="jobs-h" className="text-lg font-semibold">
            Large reports
          </h2>
          <Button variant="secondary" onClick={jobs.reload}>
            Refresh
          </Button>
        </div>
        <QueryView query={jobs} what="Report jobs">
          {(d) => (
            <ResponsiveTable
              caption="Large reports"
              columns={jobColumns(download, downloading)}
              rows={d.items}
              rowKey={(j) => j.id}
              empty={
                <EmptyState
                  title="No large reports"
                  description="Reports over 5,000 rows are prepared in the background and listed here."
                />
              }
            />
          )}
        </QueryView>
      </section>
    </div>
  );
}
