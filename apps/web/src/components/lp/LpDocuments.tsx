// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { lpApi, type DocumentCategory, type DocumentItem } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { DownloadButton } from "./DownloadButton";
import { CATEGORY_LABEL } from "./labels";

const columns: Column<DocumentItem>[] = [
  { id: "title", header: "Document", primary: true, cell: (d) => d.title },
  { id: "category", header: "Type", cell: (d) => <Badge>{CATEGORY_LABEL[d.category] ?? d.category}</Badge> },
  {
    id: "year",
    header: "Tax year",
    cell: (d) => (d.taxYear ? <span className="num">{d.taxYear}</span> : "—"),
    hideOnMobile: true,
  },
  { id: "published", header: "Shared", numeric: true, cell: (d) => formatDate(d.publishedAt) },
];

export function LpDocuments() {
  const [category, setCategory] = useState<DocumentCategory | "">("");
  const docs = useQuery((s) => lpApi.documents({ category }, s), [category]);
  return (
    <div className="flex flex-col gap-4">
      <Select
        label="Type"
        className="max-w-xs"
        value={category}
        onChange={(e) => setCategory(e.target.value as DocumentCategory | "")}
        placeholder="All documents"
        options={(Object.keys(CATEGORY_LABEL) as DocumentCategory[]).map((c) => ({
          value: c,
          label: CATEGORY_LABEL[c],
        }))}
      />
      <QueryView query={docs} what="Documents">
        {(d) => (
          <ResponsiveTable
            caption="Documents"
            columns={columns}
            rows={d.items}
            rowKey={(x) => x.id}
            rowActions={(x) => <DownloadButton id={x.id} title={x.title} audience="lp" />}
            empty={
              <EmptyState
                title={category ? "No documents of this type" : "No documents yet"}
                description="Documents your sponsors share with you will appear here."
              />
            }
          />
        )}
      </QueryView>
    </div>
  );
}

export function LpTaxCenter() {
  const docs = useQuery((s) => lpApi.documents({ category: "k1" }, s), []);
  return (
    <QueryView query={docs} what="Tax documents">
      {(d) => {
        const years = Object.keys(d.taxCenter).sort((a, b) => b.localeCompare(a));
        if (years.length === 0)
          return (
            <EmptyState
              title="No tax documents yet"
              description="Tax forms such as Schedule K-1 will appear here when they are issued."
            />
          );
        return (
          <div className="flex flex-col gap-6">
            {years.map((y) => (
              <section
                key={y}
                aria-labelledby={`tax-${y}`}
                className="rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-5"
              >
                <h2 id={`tax-${y}`} className="num text-lg font-semibold">
                  Tax year {y}
                </h2>
                <ul className="mt-3 flex flex-col divide-y divide-border">
                  {(d.taxCenter[y] ?? []).map((doc) => (
                    <li
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">{doc.title}</span>
                        <span className="block text-sm text-fg-muted">
                          Issued {formatDate(doc.publishedAt)}
                        </span>
                      </span>
                      <DownloadButton id={doc.id} title={doc.title} audience="lp" />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        );
      }}
    </QueryView>
  );
}
