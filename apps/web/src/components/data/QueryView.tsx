// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { LoadingRegion, Skeleton } from "@/components/ui/Skeleton";
import type { Query } from "@/lib/use-query";

export function ErrorPanel({
  message,
  onRetry,
  what = "This information",
}: {
  message: string;
  onRetry?: () => void;
  what?: string;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-danger/40 bg-danger-soft p-4"
    >
      <p className="font-medium text-danger">
        {what} could not be loaded. {message}
      </p>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function LoadingBlocks({ label = "Loading", rows = 4 }: { label?: string; rows?: number }) {
  return (
    <LoadingRegion label={label}>
      <div className="flex flex-col gap-3">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-14 w-full rounded-xl" />
        ))}
      </div>
    </LoadingRegion>
  );
}

/** Loading / error / ready switch for a useQuery result. Keeps stale data visible while reloading. */
export function QueryView<T>({
  query,
  children,
  loading,
  what,
}: {
  query: Query<T>;
  children: (data: T) => ReactNode;
  loading?: ReactNode;
  what?: string;
}) {
  if (query.data !== undefined) {
    return (
      <>
        {query.status === "error" ? (
          <ErrorPanel message={query.error} onRetry={query.reload} what={what} />
        ) : null}
        {children(query.data)}
      </>
    );
  }
  if (query.status === "error")
    return <ErrorPanel message={query.error} onRetry={query.reload} what={what} />;
  return <>{loading ?? <LoadingBlocks />}</>;
}
