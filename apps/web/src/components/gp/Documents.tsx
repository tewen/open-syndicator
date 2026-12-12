// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { ActionMenu, type ActionMenuItem } from "@/components/ui/ActionMenu";
import { Badge } from "@/components/ui/Badge";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/Input";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import {
  documentsApi,
  errorMessage,
  fundsApi,
  isApiError,
  putToSignedUrl,
  sha256Hex,
  type DocumentCategory,
  type DocumentItem,
  type Fund,
} from "@/lib/api";
import { openSignedUrl } from "@/lib/download";
import { formatBytes, formatDate, humanize } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { CATEGORY_LABEL } from "@/components/lp/labels";
import { StatusFor } from "./status";

const MAX_BYTES = 50 * 1024 * 1024;
const CATEGORIES = Object.keys(CATEGORY_LABEL) as DocumentCategory[];

function UploadDialog({
  funds,
  onClose,
  onUploaded,
}: {
  funds: Fund[];
  onClose: () => void;
  onUploaded: (scan: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<DocumentCategory>("report");
  const [scope, setScope] = useState<"org" | "fund">(funds.length ? "fund" : "org");
  const [fundId, setFundId] = useState(funds[0]?.id ?? "");
  const [taxYear, setTaxYear] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [step, setStep] = useState("");
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Upload a document"
      description="PDF files up to 50 MB. Files are scanned before they can be published."
      confirmLabel="Upload"
      validate={() => {
        const e: Record<string, string> = {};
        if (!file) e.file = "Choose a PDF file.";
        else if (file.type && file.type !== "application/pdf") e.file = "Only PDF files can be uploaded.";
        else if (file.size > MAX_BYTES) e.file = "The file is larger than 50 MB.";
        if (!title.trim()) e.title = "Enter a title.";
        if (scope === "fund" && !fundId) e.fund = "Choose a fund.";
        if (taxYear && !/^(19|20|21)\d{2}$/.test(taxYear)) e.taxYear = "Enter a four-digit year.";
        if (category === "k1" && !taxYear) e.taxYear = "Tax forms need a tax year.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const f = file!;
        setStep("Checking the file…");
        const sha256 = await sha256Hex(f);
        setStep("Uploading…");
        const up = await documentsApi.uploadUrl({
          scope,
          scopeId: scope === "fund" ? fundId : null,
          category,
          title: title.trim(),
          taxYear: taxYear ? Number(taxYear) : null,
          contentType: "application/pdf",
          sizeBytes: f.size,
          sha256,
        });
        await putToSignedUrl(up.uploadUrl, f, "application/pdf");
        setStep("Scanning…");
        const { scanStatus } = await documentsApi.complete(up.documentId);
        setStep("");
        onUploaded(scanStatus);
      }}
    >
      <FileInput
        label="File"
        accept="application/pdf,.pdf"
        error={errors.file}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          setFile(f);
          if (f && !title) setTitle(f.name.replace(/\.pdf$/i, ""));
        }}
      />
      <Input
        label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        error={errors.title}
        maxLength={200}
      />
      <Select
        label="Type"
        value={category}
        onChange={(e) => setCategory(e.target.value as DocumentCategory)}
        options={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
      />
      <Select
        label="Shared with"
        value={scope}
        onChange={(e) => setScope(e.target.value as "org" | "fund")}
        options={[
          ...(funds.length ? [{ value: "fund", label: "Investors in a fund" }] : []),
          { value: "org", label: "All investors in the organization" },
        ]}
      />
      {scope === "fund" ? (
        <Select
          label="Fund"
          value={fundId}
          onChange={(e) => setFundId(e.target.value)}
          options={funds.map((f) => ({ value: f.id, label: f.name }))}
          error={errors.fund}
        />
      ) : null}
      <Input
        label="Tax year"
        optional={category !== "k1"}
        inputMode="numeric"
        maxLength={4}
        value={taxYear}
        onChange={(e) => setTaxYear(e.target.value)}
        error={errors.taxYear}
      />
      {step ? (
        <p role="status" className="text-sm text-fg-muted">
          {step}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}

export function DocumentsPage() {
  const toast = useToast();
  const [category, setCategory] = useState<DocumentCategory | "">("");
  const docs = useQuery((s) => documentsApi.list({ category }, s), [category]);
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [uploading, setUploading] = useState(false);
  const [publishing, setPublishing] = useState<DocumentItem | null>(null);
  const [notify, setNotify] = useState(true);
  const fundName = (id: string | null) => funds.data?.items.find((f) => f.id === id)?.name;

  const columns: Column<DocumentItem>[] = [
    { id: "title", header: "Title", primary: true, cell: (d) => d.title },
    { id: "type", header: "Type", cell: (d) => <Badge>{CATEGORY_LABEL[d.category] ?? d.category}</Badge> },
    {
      id: "scope",
      header: "Shared with",
      cell: (d) =>
        d.scope === "fund"
          ? (fundName(d.scopeId) ?? "Fund")
          : d.scope === "org"
            ? "Everyone"
            : humanize(d.scope),
    },
    { id: "scan", header: "Scan", cell: (d) => <StatusFor status={d.scanStatus} />, hideOnMobile: true },
    {
      id: "published",
      header: "Published",
      cell: (d) =>
        d.supersededBy ? (
          <Badge>Replaced</Badge>
        ) : d.publishedAt ? (
          formatDate(d.publishedAt)
        ) : (
          <span className="text-fg-muted">Not published</span>
        ),
    },
    { id: "size", header: "Size", numeric: true, cell: (d) => formatBytes(d.sizeBytes), hideOnMobile: true },
  ];

  const actions = (d: DocumentItem) => {
    const items: ActionMenuItem[] = [];
    if (d.scanStatus === "clean")
      items.push({
        id: "download",
        label: "Download",
        onSelect: async () => {
          try {
            openSignedUrl((await documentsApi.download(d.id)).url);
          } catch (err) {
            if (!(isApiError(err) && err.redirecting))
              toast.show({ title: "Download failed", description: errorMessage(err), tone: "danger" });
          }
        },
      });
    if (d.scanStatus === "clean" && !d.publishedAt)
      items.push({ id: "publish", label: "Publish to investors", onSelect: () => setPublishing(d) });
    if (!d.publishedAt && d.reviewStatus !== "approved")
      items.push({
        id: "approve",
        label: "Approve for publishing",
        description: "Reviewer step, if your organization requires it",
        onSelect: async () => {
          try {
            await documentsApi.approve(d.id);
            toast.show({ title: "Document approved", tone: "success" });
            docs.reload();
          } catch (err) {
            if (!(isApiError(err) && err.redirecting))
              toast.show({ title: "Could not approve", description: errorMessage(err), tone: "danger" });
          }
        },
      });
    return items.length ? <ActionMenu label={`Actions for ${d.title}`} items={items} /> : null;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <Select
          label="Type"
          className="w-full sm:max-w-xs"
          value={category}
          onChange={(e) => setCategory(e.target.value as DocumentCategory | "")}
          placeholder="All types"
          options={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
        />
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/app/documents/k1/new" variant="secondary">
            Upload K-1s in bulk
          </ButtonLink>
          <Button onClick={() => setUploading(true)} disabled={!funds.data}>
            Upload document
          </Button>
        </div>
      </div>
      <QueryView query={docs} what="Documents">
        {(d) => (
          <ResponsiveTable
            caption="Documents"
            columns={columns}
            rows={d.items}
            rowKey={(x) => x.id}
            rowActions={actions}
            empty={
              <EmptyState
                title="No documents yet"
                description="Upload reports, notices and tax forms to share them with investors."
              />
            }
          />
        )}
      </QueryView>
      {uploading && funds.data ? (
        <UploadDialog
          funds={funds.data.items}
          onClose={() => setUploading(false)}
          onUploaded={(scan) => {
            toast.show({
              title: scan === "clean" ? "Uploaded and scanned" : "Upload needs attention",
              description:
                scan === "clean"
                  ? "Publish it when you're ready to share it."
                  : `Scan result: ${humanize(scan)}. It can't be published.`,
              tone: scan === "clean" ? "success" : "danger",
            });
            docs.reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={!!publishing}
        onClose={() => setPublishing(null)}
        title={`Publish ${publishing?.title ?? ""}`}
        description="Investors who can see this document will find it in their portal."
        confirmLabel="Publish"
        onConfirm={async () => {
          const r = await documentsApi.publish(publishing!.id, notify);
          toast.show({
            title: "Published",
            description: notify ? `${r.notified} investors notified.` : undefined,
            tone: "success",
          });
          docs.reload();
        }}
      >
        <Checkbox
          label="Email investors a link to the document"
          checked={notify}
          onChange={(e) => setNotify(e.target.checked)}
        />
      </ConfirmDialog>
    </div>
  );
}
