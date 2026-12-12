// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, type ReactNode } from "react";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { fundsApi, type Fund } from "@/lib/api";
import { useQuery, useSearchParamState } from "@/lib/use-query";
import { ErrorPanel } from "./QueryView";

/**
 * Fund picker backed by GET /v1/funds, stored in the ?fund= URL parameter so the choice survives
 * reloads and can be linked. Renders children with the selected fund.
 */
export function FundScope({
  children,
  label = "Fund",
}: {
  children: (fund: Fund, funds: Fund[]) => ReactNode;
  label?: string;
}) {
  const funds = useQuery((s) => fundsApi.list(s), []);
  const [fundId, setFundId] = useSearchParamState("fund");
  const items = funds.data?.items ?? [];
  const selected = items.find((f) => f.id === fundId) ?? items[0];

  useEffect(() => {
    if (selected && selected.id !== fundId) setFundId(selected.id);
  }, [selected, fundId, setFundId]);

  if (funds.status === "error" && !funds.data)
    return <ErrorPanel what="Funds" message={funds.error} onRetry={funds.reload} />;
  if (!funds.data) return <Skeleton className="h-11 w-full max-w-sm" />;
  if (items.length === 0 || !selected)
    return (
      <EmptyState
        title="No funds yet"
        description="Create a fund and its equity classes first."
        action={<ButtonLink href="/app/funds">Go to funds</ButtonLink>}
      />
    );
  return (
    <div className="flex flex-col gap-5">
      {items.length > 1 ? (
        <Select
          label={label}
          className="max-w-sm"
          value={selected.id}
          onChange={(e) => setFundId(e.target.value)}
          options={items.map((f) => ({ value: f.id, label: f.name }))}
        />
      ) : (
        <p className="text-sm text-fg-muted">
          Fund: <span className="font-medium text-fg">{selected.name}</span>
        </p>
      )}
      {children(selected, items)}
    </div>
  );
}
