// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

export interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
  /** Heading level for the title (defaults to h2). */
  headingLevel?: 2 | 3;
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  className,
  headingLevel = 2,
}: EmptyStateProps) {
  const H = `h${headingLevel}` as const;
  return (
    <div
      className={cx(
        "flex flex-col items-center rounded-xl border border-dashed border-border-strong/50 bg-surface px-6 py-10 text-center",
        className,
      )}
    >
      <div
        className="mb-3 flex size-12 items-center justify-center rounded-full bg-surface-2 text-fg-muted"
        aria-hidden="true"
      >
        {icon ?? (
          <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.75">
            <rect x="4" y="5" width="16" height="14" rx="2" />
            <path d="M4 10h16M9 14h6" strokeLinecap="round" />
          </svg>
        )}
      </div>
      <H className="text-base font-semibold text-fg">{title}</H>
      {description ? <p className="mt-1 max-w-sm text-sm text-fg-muted">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
