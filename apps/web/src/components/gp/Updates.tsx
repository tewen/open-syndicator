// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { QueryView } from "@/components/data/QueryView";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { communicationsApi, type Communication } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { StatusFor } from "./status";

function pct(n: number, of: number): string {
  return of ? `${Math.round((n / of) * 100)}%` : "—";
}

const columns: Column<Communication>[] = [
  {
    id: "subject",
    header: "Subject",
    primary: true,
    cell: (c) => (
      <span className="inline-flex flex-wrap items-center gap-2">
        {c.subject}
        {c.isMarketing ? <Badge>Marketing</Badge> : null}
      </span>
    ),
  },
  { id: "status", header: "Status", cell: (c) => <StatusFor status={c.status} /> },
  {
    id: "when",
    header: "Sent or scheduled",
    cell: (c) =>
      c.status === "scheduled"
        ? formatDateTime(c.scheduledFor)
        : c.status === "sent"
          ? formatDateTime(c.sentAt ?? c.scheduledFor)
          : "—",
  },
  {
    id: "recipients",
    header: "Recipients",
    numeric: true,
    cell: (c) => (c.stats ? c.stats.recipients.toLocaleString("en-US") : "—"),
    hideOnMobile: true,
  },
  {
    id: "opened",
    header: "Opened",
    numeric: true,
    cell: (c) => (c.stats ? pct(c.stats.opened, c.stats.recipients) : "—"),
    hideOnMobile: true,
  },
];

export function UpdatesList() {
  const list = useQuery((s) => communicationsApi.list(s), []);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <ButtonLink href="/app/updates/new">New update</ButtonLink>
      </div>
      <QueryView query={list} what="Updates">
        {(d) => (
          <ResponsiveTable
            caption="Updates"
            columns={columns}
            rows={d.items}
            rowKey={(c) => c.id}
            rowHref={(c) => `/app/updates/${c.id}`}
            empty={
              <EmptyState
                title="No updates yet"
                description="Write an update to keep investors informed. They also appear in the investor portal."
              />
            }
          />
        )}
      </QueryView>
    </div>
  );
}
