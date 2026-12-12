// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";

export function FormAlert({
  children,
  tone = "danger",
}: {
  children: ReactNode;
  tone?: "danger" | "success";
}) {
  return (
    <div
      role="alert"
      className={
        tone === "danger"
          ? "rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
          : "rounded-lg border border-success/40 bg-success-soft px-4 py-3 text-sm font-medium text-success"
      }
    >
      {children}
    </div>
  );
}
