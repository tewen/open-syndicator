// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { QueryView } from "@/components/data/QueryView";
import { EmptyState } from "@/components/ui/EmptyState";
import { Markdown } from "@/components/ui/Markdown";
import { lpApi } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useQuery } from "@/lib/use-query";

export function LpUpdatesList() {
  const updates = useQuery((s) => lpApi.updates(s), []);
  return (
    <QueryView query={updates} what="Updates">
      {(d) =>
        d.items.length === 0 ? (
          <EmptyState title="No updates yet" description="Updates from your sponsors will appear here." />
        ) : (
          <ul className="flex flex-col gap-3">
            {d.items.map((u) => (
              <li key={u.id}>
                <Link
                  href={`/portal/updates/${u.id}`}
                  className="flex min-h-tap flex-col rounded-xl border border-border bg-surface p-4 no-underline shadow-sm hover:bg-surface-2"
                >
                  <span className="font-semibold text-fg">{u.subject}</span>
                  <span className="text-sm text-fg-muted">{formatDate(u.sentAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )
      }
    </QueryView>
  );
}

export function LpUpdateDetail({ id }: { id: string }) {
  const update = useQuery((s) => lpApi.update(id, s), [id]);
  return (
    <QueryView query={update} what="This update">
      {(u) => (
        <article className="rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-6">
          <h1 className="text-2xl font-semibold tracking-tight">{u.subject}</h1>
          <p className="mt-1 mb-5 text-sm text-fg-muted">{formatDate(u.sentAt)}</p>
          <Markdown source={u.bodyMarkdown} />
        </article>
      )}
    </QueryView>
  );
}
