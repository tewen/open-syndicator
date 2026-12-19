// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { ProductMark } from "@/components/shell/Logo";

/** Centered layout for sign-in and MFA screens. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-8 sm:justify-center sm:py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <ProductMark />
          <span className="text-lg font-semibold tracking-tight">Open Syndicator</span>
        </div>
        <main id="main" className="rounded-2xl border border-border bg-surface p-5 shadow-sm sm:p-8">
          {children}
        </main>
        <p className="mt-6 text-center text-xs text-fg-muted">Open-source investor management · AGPL-3.0</p>
      </div>
    </div>
  );
}
