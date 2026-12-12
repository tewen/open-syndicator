// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Button } from "@/components/ui/Button";
import { useSession } from "@/lib/session";

/** Shows a retry banner if the session could not be loaded (e.g. API unreachable). */
export function SessionStatus() {
  const { status, error, reload } = useSession();
  if (status !== "error") return null;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-danger/40 bg-danger-soft p-4 sm:flex-row sm:items-center"
    >
      <p className="flex-1 text-sm font-medium text-danger">Your session could not be loaded. {error}</p>
      <Button variant="secondary" onClick={reload}>
        Try again
      </Button>
    </div>
  );
}
