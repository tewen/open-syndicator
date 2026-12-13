// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { useState } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileInput } from "@/components/ui/FileInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { StatTile } from "@/components/ui/StatTile";
import { Stepper, type StepValidationResult } from "@/components/ui/Stepper";
import { useToast } from "@/components/ui/Toast";
import {
  ApiError,
  errorMessage,
  IMPORT_FIELDS,
  importsApi,
  isApiError,
  type ImportBatch,
  type ImportContactChange,
  type ImportFieldValue,
  type ImportKind,
  type ImportPlan,
  type ImportRowError,
} from "@/lib/api";
import { csvHeader, csvRowCount, normalizeHeader } from "@/lib/csv";
import { formatDateTime, humanize } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;

const KIND_INFO: Record<ImportKind, { label: string; description: string }> = {
  contacts: { label: "Contacts", description: "People in your CRM: names, emails, tags and status." },
  positions: { label: "Positions", description: "Investing entities and their commitments to fund classes." },
  ledger: {
    label: "Ledger history",
    description:
      "Past contributions, distributions and other transactions. Use type gp_promote, with fund, date and amount only, for promote the GP was already paid.",
  },
};

const FIELD_LABEL: Record<string, string> = {
  relationship_started_at: "Relationship started",
  relationship_notes: "Relationship notes",
  tax_id: "Tax ID",
  entity_name: "Entity name",
  entity_type: "Entity type",
  effective_date: "Effective date",
};
const fieldLabel = (f: string) => FIELD_LABEL[f] ?? humanize(f);

function autoMap(kind: ImportKind, headers: string[]): Record<string, string> {
  const byNorm = new Map(headers.map((h) => [normalizeHeader(h), h]));
  const out: Record<string, string> = {};
  for (const f of IMPORT_FIELDS[kind].fields) {
    const h = byNorm.get(f);
    if (h) out[f] = h;
  }
  return out;
}

const errorColumns: Column<ImportRowError & { key: string }>[] = [
  { id: "row", header: "Row", numeric: true, cell: (e) => (e.row > 0 ? e.row : "—") },
  { id: "field", header: "Column", cell: (e) => (e.field ? fieldLabel(e.field) : "—") },
  { id: "message", header: "Problem", primary: true, cell: (e) => e.message },
];

const showValue = (v: ImportFieldValue) =>
  v === null || v === "" ? "(blank)" : Array.isArray(v) ? v.join(", ") || "(none)" : v;

const changeColumns: Column<ImportContactChange & { key: string }>[] = [
  { id: "row", header: "Row", numeric: true, cell: (c) => c.row },
  { id: "email", header: "Contact", primary: true, cell: (c) => c.email },
  {
    id: "changes",
    header: "Changes",
    cell: (c) => (
      <ul className="flex flex-col gap-1">
        {Object.entries(c.fields).map(([f, v]) => (
          <li key={f}>
            <span className="font-medium">{fieldLabel(f)}:</span> {showValue(v.from)}{" "}
            <span aria-hidden>→</span>
            <span className="sr-only">changes to</span> {showValue(v.to)}
          </li>
        ))}
      </ul>
    ),
  },
];

function PlanSummary({ plan, committed }: { plan: ImportPlan; committed: boolean }) {
  const verb = committed ? "Created" : "Will create";
  const tiles = [
    { label: `${verb}: contacts`, value: plan.create.contacts },
    { label: `${verb}: entities`, value: plan.create.entities },
    { label: `${verb}: positions`, value: plan.create.positions },
    { label: `${verb}: ledger entries`, value: plan.create.ledger },
    { label: `${verb}: GP promote entries`, value: plan.create.gpPromote ?? 0 },
    { label: committed ? "Updated: contacts" : "Will update: contacts", value: plan.update?.contacts ?? 0 },
  ].filter((t) => t.value > 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Rows in file" value={plan.rows.toLocaleString("en-US")} />
        {tiles.map((t) => (
          <StatTile key={t.label} label={t.label} value={t.value.toLocaleString("en-US")} />
        ))}
        <StatTile
          label="Already on file"
          value={(plan.existing.contacts + plan.existing.entities).toLocaleString("en-US")}
          sublabel={`${plan.existing.contacts} contacts, ${plan.existing.entities} entities`}
        />
        <StatTile
          label="Errors"
          value={plan.errors.length.toLocaleString("en-US")}
          sublabelTone={plan.errors.length ? "danger" : "success"}
          sublabel={plan.errors.length ? "Must be fixed" : "None"}
        />
      </div>
      {plan.warnings.length ? (
        <ul className="flex flex-col gap-1 rounded-lg bg-warning-soft px-4 py-3 text-sm text-warning">
          {plan.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {plan.changes?.length ? (
        <ResponsiveTable
          caption={`${committed ? "Changes made" : "Changes to existing contacts"} (${plan.update?.contacts ?? plan.changes.length})`}
          captionVisible
          columns={changeColumns}
          rows={plan.changes.map((c) => ({ ...c, key: `${c.row}` }))}
          rowKey={(c) => c.key}
        />
      ) : null}
      {plan.update && plan.changes && plan.update.contacts > plan.changes.length ? (
        <p className="text-sm text-fg-muted">
          Showing the first {plan.changes.length} of {plan.update.contacts} updated contacts.
        </p>
      ) : null}
      {plan.errors.length ? (
        <ResponsiveTable
          caption={`Row errors (${plan.errors.length})`}
          captionVisible
          columns={errorColumns}
          rows={plan.errors.slice(0, 500).map((e, i) => ({ ...e, key: `${i}` }))}
          rowKey={(e) => e.key}
        />
      ) : null}
      {plan.errors.length > 500 ? (
        <p className="text-sm text-fg-muted">Showing the first 500 of {plan.errors.length} errors.</p>
      ) : null}
    </div>
  );
}

function Wizard({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<ImportKind>("contacts");
  const [file, setFile] = useState<{ name: string; text: string; headers: string[]; rows: number } | null>(
    null,
  );
  const [fileError, setFileError] = useState<string>();
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [updateExisting, setUpdateExisting] = useState(false);
  const update = kind === "contacts" && updateExisting;
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [result, setResult] = useState<ImportPlan | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [wizardKey, setWizardKey] = useState(0);

  const onFile = async (f: File | undefined) => {
    setFileError(undefined);
    setFile(null);
    setPlan(null);
    if (!f) return;
    if (f.size > MAX_BYTES) return setFileError("The file is larger than 5 MB. Split it into smaller files.");
    const text = await f.text();
    const headers = csvHeader(text);
    if (!headers.length) return setFileError("The file looks empty. The first row must be column headings.");
    setFile({ name: f.name, text, headers, rows: csvRowCount(text) });
    setMapping(autoMap(kind, headers));
  };

  const fields = IMPORT_FIELDS[kind];

  const validateFile = (): StepValidationResult => {
    if (!file) return { file: fileError ?? "Choose a CSV file." };
    if (file.rows === 0) return { file: "The file has headings but no rows." };
    if (file.rows > MAX_ROWS)
      return {
        file: `The file has ${file.rows.toLocaleString("en-US")} rows. The limit is ${MAX_ROWS.toLocaleString("en-US")}.`,
      };
    return true;
  };

  const runDry = async (): Promise<StepValidationResult> => {
    const missing = fields.required.filter((f) => !mapping[f]);
    if (missing.length)
      return Object.fromEntries(
        missing.map((f) => [`map-${f}`, "Choose the column for this required field."]),
      );
    try {
      setPlan(await importsApi.run({ kind, csv: file!.text, mapping, dryRun: true, updateExisting: update }));
      return true;
    } catch (err) {
      if (isApiError(err) && err.redirecting) return "Redirecting…";
      return errorMessage(err);
    }
  };

  if (result) {
    return (
      <Card
        title="Import complete"
        description={
          result.alreadyImported
            ? "This exact file was already imported, so nothing new was created."
            : undefined
        }
      >
        <PlanSummary plan={result} committed />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setResult(null);
              setPlan(null);
              setFile(null);
              setWizardKey((k) => k + 1);
            }}
          >
            Import another file
          </Button>
          <Link href="/app/investors" className="inline-flex min-h-tap items-center px-2 font-medium">
            Go to investors
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <Stepper
      key={wizardKey}
      label="Import wizard"
      completeLabel="Import now"
      onComplete={async () => {
        setCommitError(null);
        try {
          const r = await importsApi.run({
            kind,
            csv: file!.text,
            mapping,
            dryRun: false,
            updateExisting: update,
          });
          if (r.status === "rejected") {
            setPlan(r);
            setCommitError(
              "The import was rejected because the data changed since the check. Review the errors below.",
            );
            return;
          }
          setResult(r);
          onDone();
        } catch (err) {
          if (!(isApiError(err) && err.redirecting)) setCommitError(errorMessage(err));
        }
      }}
      steps={[
        {
          id: "file",
          title: "Choose a file",
          description: "CSV with a header row, up to 5 MB and 20,000 rows.",
          validate: validateFile,
          content: ({ fieldErrors }) => (
            <div className="flex flex-col gap-4">
              <fieldset>
                <legend className="mb-2 text-sm font-medium">What are you importing?</legend>
                <div className="flex flex-col gap-2">
                  {(Object.keys(KIND_INFO) as ImportKind[]).map((k) => (
                    <label
                      key={k}
                      className="flex min-h-tap cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[:checked]:border-brand has-[:checked]:bg-brand-soft"
                    >
                      <input
                        type="radio"
                        name="kind"
                        value={k}
                        checked={kind === k}
                        onChange={() => {
                          setKind(k);
                          setPlan(null);
                          if (file) setMapping(autoMap(k, file.headers));
                        }}
                        className="mt-1 size-5 accent-[var(--os-brand)]"
                      />
                      <span>
                        <span className="block font-medium">{KIND_INFO[k].label}</span>
                        <span className="block text-sm text-fg-muted">{KIND_INFO[k].description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {kind === "contacts" ? (
                <label className="flex min-h-tap cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    checked={updateExisting}
                    onChange={(e) => {
                      setUpdateExisting(e.target.checked);
                      setPlan(null);
                    }}
                    className="mt-1 size-5 accent-[var(--os-brand)]"
                  />
                  <span>
                    <span className="block font-medium">Update existing contacts</span>
                    <span className="block text-sm text-fg-muted">
                      When a row&apos;s email matches a contact you already have, change that contact to match
                      the file. Blank cells leave values as they are, and tags are added. You&apos;ll see
                      every change before anything is saved.
                    </span>
                  </span>
                </label>
              ) : null}
              <FileInput
                label="CSV file"
                accept=".csv,text/csv"
                onChange={(e) => void onFile(e.target.files?.[0])}
                error={fileError ?? fieldErrors.file}
              />
              {file ? (
                <p className="text-sm text-fg-muted">
                  {file.name}: {file.headers.length} columns, {file.rows.toLocaleString("en-US")} rows
                </p>
              ) : null}
            </div>
          ),
        },
        {
          id: "map",
          title: "Match columns",
          description: "Tell us which column holds each field. Matching headings are filled in for you.",
          validate: runDry,
          content: ({ fieldErrors }) => (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {fields.fields.map((f) => {
                const required = fields.required.includes(f);
                return (
                  <Select
                    key={f}
                    label={fieldLabel(f)}
                    optional={!required}
                    value={mapping[f] ?? ""}
                    placeholder="Not in this file"
                    onChange={(e) => {
                      setPlan(null);
                      const next = { ...mapping };
                      if (e.target.value) next[f] = e.target.value;
                      else delete next[f];
                      setMapping(next);
                    }}
                    options={(file?.headers ?? []).map((h) => ({ value: h, label: h }))}
                    error={fieldErrors[`map-${f}`]}
                  />
                );
              })}
            </div>
          ),
        },
        {
          id: "review",
          title: "Review",
          description: "This is a dry run: nothing has been saved yet.",
          validate: () =>
            plan && plan.errors.length
              ? "Fix the row errors in your file, then go back and choose it again."
              : true,
          content: (
            <div className="flex flex-col gap-4">
              {commitError ? <FormAlert>{commitError}</FormAlert> : null}
              {plan ? <PlanSummary plan={plan} committed={false} /> : null}
            </div>
          ),
        },
      ]}
    />
  );
}

function History({ version }: { version: number }) {
  const toast = useToast();
  const history = useQuery((s) => importsApi.history(s), [version]);
  const [rollingBack, setRollingBack] = useState<ImportBatch | null>(null);
  const columns: Column<ImportBatch>[] = [
    { id: "date", header: "Imported", primary: true, cell: (b) => formatDateTime(b.created_at) },
    { id: "kind", header: "Type", cell: (b) => KIND_INFO[b.kind]?.label ?? b.kind },
    {
      id: "status",
      header: "Status",
      cell: (b) => <StatusFor status={b.rolled_back_at ? "rolled_back" : b.status} />,
    },
    {
      id: "rows",
      header: "Rows",
      numeric: true,
      cell: (b) => b.summary?.rows.toLocaleString("en-US") ?? "—",
    },
  ];
  return (
    <section aria-labelledby="history-h" className="flex flex-col gap-3">
      <h2 id="history-h" className="text-lg font-semibold">
        Import history
      </h2>
      <QueryView query={history} what="Import history">
        {(d) => {
          const rows = d.items.filter((b) => !b.dry_run);
          return (
            <ResponsiveTable
              caption="Import history"
              columns={columns}
              rows={rows}
              rowKey={(b) => b.id}
              rowActions={(b) =>
                b.status === "committed" && !b.rolled_back_at ? (
                  <Button
                    variant="secondary"
                    onClick={() => setRollingBack(b)}
                    aria-label={`Roll back import from ${formatDateTime(b.created_at)}`}
                  >
                    Roll back
                  </Button>
                ) : null
              }
              empty={
                <EmptyState
                  title="No imports yet"
                  description="Completed imports appear here and can be rolled back."
                />
              }
            />
          );
        }}
      </QueryView>
      <ConfirmDialog
        open={!!rollingBack}
        onClose={() => setRollingBack(null)}
        title="Roll back this import"
        description="Removes the contacts, entities, positions, ledger entries and GP promote history this import created, and undoes its changes to existing contacts (except fields edited since). It isn't possible once records are used elsewhere, for example in a capital call or distribution."
        confirmLabel="Roll back"
        variant="danger"
        onConfirm={async () => {
          try {
            const r = await importsApi.rollback(rollingBack!.id);
            const { contactsRestored: restored = 0, ...removed } = r.rolledBack;
            const total = Object.values(removed).reduce((a, b) => a + b, 0);
            toast.show({
              title: "Import rolled back",
              description: restored
                ? `${total} records removed, ${restored} contacts restored.`
                : `${total} records removed.`,
              tone: "success",
            });
            history.reload();
          } catch (err) {
            if (isApiError(err) && err.code === "import_in_use") {
              throw new ApiError(
                409,
                err.code,
                "Some records from this import are already in use, so it can't be rolled back. Remove or adjust those records first.",
              );
            }
            throw err;
          }
        }}
      />
    </section>
  );
}

export function ImportPage() {
  const [version, setVersion] = useState(0);
  return (
    <div className="flex flex-col gap-10">
      <Wizard onDone={() => setVersion((v) => v + 1)} />
      <History version={version} />
    </div>
  );
}
