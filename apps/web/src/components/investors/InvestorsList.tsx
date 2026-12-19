// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Badge, StatusPill, type Tone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { LoadingRegion, Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import {
  contactsApi,
  CONTACT_STATUSES,
  errorMessage,
  isApiError,
  type Contact,
  type ContactStatus,
} from "@/lib/api";

const PAGE_SIZE = 25;

const STATUS_LABEL: Record<ContactStatus, string> = {
  lead: "Lead",
  prospect: "Prospect",
  investor: "Investor",
  inactive: "Inactive",
};
const STATUS_TONE: Record<ContactStatus, Tone> = {
  lead: "neutral",
  prospect: "info",
  investor: "success",
  inactive: "warning",
};

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : dateFormat.format(d);
}

function fullName(c: Contact): string {
  return `${c.firstName} ${c.lastName}`.trim() || "Unnamed contact";
}

type LoadState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" };

export function InvestorsList() {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [status, setStatus] = useState<ContactStatus | "">("");
  const [items, setItems] = useState<Contact[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const moreCtrl = useRef<AbortController | null>(null);

  // Debounce the search box.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  // First page whenever filters change.
  useEffect(() => {
    const ctrl = new AbortController();
    moreCtrl.current?.abort();
    setState({ kind: "loading" });
    setMoreError(null);
    contactsApi
      .list({ limit: PAGE_SIZE, q: debouncedQuery, status }, ctrl.signal)
      .then((page) => {
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setState({ kind: "ready" });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || (isApiError(err) && err.redirecting)) return;
        setState({ kind: "error", message: errorMessage(err) });
      });
    return () => ctrl.abort();
  }, [debouncedQuery, status, attempt]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    const ctrl = new AbortController();
    moreCtrl.current = ctrl;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await contactsApi.list(
        { cursor: nextCursor, limit: PAGE_SIZE, q: debouncedQuery, status },
        ctrl.signal,
      );
      setItems((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...page.items.filter((c) => !seen.has(c.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (err) {
      if (!ctrl.signal.aborted && !(isApiError(err) && err.redirecting)) setMoreError(errorMessage(err));
    } finally {
      if (moreCtrl.current === ctrl) setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, debouncedQuery, status]);

  const filtered = debouncedQuery !== "" || status !== "";

  const columns: Column<Contact>[] = [
    { id: "name", header: "Name", primary: true, cell: fullName },
    {
      id: "email",
      header: "Email",
      cell: (c) => c.email ?? <span className="text-fg-muted">No email</span>,
      className: "break-all",
    },
    {
      id: "status",
      header: "Status",
      cell: (c) => (
        <StatusPill tone={STATUS_TONE[c.status] ?? "neutral"}>
          {STATUS_LABEL[c.status] ?? c.status}
        </StatusPill>
      ),
    },
    {
      id: "tags",
      header: "Tags",
      hideOnMobile: true,
      cell: (c) =>
        c.tags.length ? (
          <span className="flex flex-wrap gap-1">
            {c.tags.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
          </span>
        ) : (
          <span className="text-fg-muted">—</span>
        ),
    },
    { id: "created", header: "Added", numeric: true, cell: (c) => formatDate(c.createdAt) },
  ];

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        aria-label="Filter investors"
        onSubmit={(e) => e.preventDefault()}
        className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_12rem]"
      >
        <Input
          label="Search"
          hideLabel
          type="search"
          placeholder="Search by name or email"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
        />
        <Select
          label="Status"
          hideLabel
          value={status}
          onChange={(e) => setStatus(e.target.value as ContactStatus | "")}
          placeholder="All statuses"
          options={CONTACT_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
        />
      </form>

      <p role="status" className="sr-only">
        {state.kind === "ready"
          ? `Showing ${items.length} ${items.length === 1 ? "investor" : "investors"}${nextCursor ? ", more available" : ""}.`
          : ""}
      </p>

      {state.kind === "loading" ? (
        <LoadingRegion label="Loading investors">
          <div className="flex flex-col gap-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-xl" />
            ))}
          </div>
        </LoadingRegion>
      ) : state.kind === "error" ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-xl border border-danger/40 bg-danger-soft p-4"
        >
          <p className="font-medium text-danger">Investors could not be loaded. {state.message}</p>
          <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <ResponsiveTable
            caption="Investors"
            columns={columns}
            rows={items}
            rowKey={(c) => c.id}
            rowActions={(c) => (
              <ActionMenu
                label={`Actions for ${fullName(c)}`}
                items={[
                  {
                    id: "copy-email",
                    label: "Copy email address",
                    disabled: !c.email,
                    onSelect: () => {
                      if (!c.email) return;
                      navigator.clipboard
                        .writeText(c.email)
                        .then(() => toast.show({ title: "Email address copied", tone: "success" }))
                        .catch(() => toast.show({ title: "Could not copy email address", tone: "danger" }));
                    },
                  },
                ]}
              />
            )}
            empty={
              filtered ? (
                <EmptyState
                  title="No matching investors"
                  description="Try a different search or status filter."
                />
              ) : (
                <EmptyState
                  title="No investors yet"
                  description="Investors and prospects you add will appear here."
                />
              )
            }
          />
          {moreError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              More investors could not be loaded. {moreError}
            </p>
          ) : null}
          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                onClick={loadMore}
                loading={loadingMore}
                loadingLabel="Loading more investors"
              >
                Load more
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
