// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

/** Decorative loading placeholder. Pair with a visually hidden status message (see LoadingRegion). */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx("os-pulse block rounded-md bg-surface-sunken", className)} />;
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("flex flex-col gap-2", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx("h-3.5", i === lines - 1 ? "w-3/5" : "w-full")} />
      ))}
    </span>
  );
}

/** Announces loading to assistive tech while showing skeleton children. */
export function LoadingRegion({
  label = "Loading",
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div aria-busy="true" className={className}>
      <span role="status" className="sr-only">
        {label}
      </span>
      {children}
    </div>
  );
}
