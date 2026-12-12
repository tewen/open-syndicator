// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

export interface StatTileProps {
  label: string;
  /** Pre-formatted value (e.g. formatCents(...)). Rendered with tabular numerals. */
  value: ReactNode;
  sublabel?: ReactNode;
  /** Optional tone for the sublabel (e.g. a change indicator). Always paired with text. */
  sublabelTone?: "neutral" | "success" | "warning" | "danger";
  className?: string;
}

const subTones = {
  neutral: "text-fg-muted",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const;

export function StatTile({ label, value, sublabel, sublabelTone = "neutral", className }: StatTileProps) {
  return (
    <div className={cx("rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-5", className)}>
      <dl>
        <dt className="text-sm font-medium text-fg-muted">{label}</dt>
        <dd className="num mt-1 text-2xl font-semibold tracking-tight text-fg break-words sm:text-[1.75rem]">
          {value}
        </dd>
        {sublabel ? <dd className={cx("mt-1 text-sm", subTones[sublabelTone])}>{sublabel}</dd> : null}
      </dl>
    </div>
  );
}
