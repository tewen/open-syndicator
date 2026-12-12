// SPDX-License-Identifier: AGPL-3.0-only
import type { Branding } from "@/lib/branding";
import { cx } from "@/lib/cx";

/** Product mark used when a tenant has no logo. */
export function ProductMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cx("size-8 shrink-0", className)} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--os-brand)" />
      <path
        d="M9 21.5V12l7-4 7 4v9.5"
        fill="none"
        stroke="var(--os-on-brand)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M13 21.5v-5h6v5"
        fill="none"
        stroke="var(--os-on-brand)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Tenant logo (validated URL from Branding) or the product mark plus a wordmark. The logo is a
 * plain <img> so no tenant markup is ever rendered.
 */
export function Logo({
  branding,
  className,
  markOnly = false,
}: {
  branding: Branding;
  className?: string;
  markOnly?: boolean;
}) {
  if (branding.logoUrl) {
    return (
      <img
        src={branding.logoUrl}
        alt={branding.name}
        className={cx("h-8 w-auto max-w-40 object-contain", className)}
      />
    );
  }
  return (
    <span className={cx("inline-flex min-w-0 items-center gap-2.5", className)}>
      <ProductMark />
      <span
        className={cx(
          markOnly ? "sr-only" : "truncate text-[0.9375rem] font-semibold tracking-tight text-fg",
        )}
      >
        {branding.name}
      </span>
    </span>
  );
}
