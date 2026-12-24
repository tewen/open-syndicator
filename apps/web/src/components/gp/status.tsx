// SPDX-License-Identifier: AGPL-3.0-only
import { StatusPill, type Tone } from "@/components/ui/Badge";
import { humanize } from "@/lib/format";

const TONES: Record<string, Tone> = {
  draft: "neutral",
  active: "info",
  closed: "neutral",
  confirmed: "info",
  authorized: "brand",
  sending: "warning",
  partially_failed: "danger",
  completed: "success",
  cancelled: "neutral",
  paid: "success",
  partial: "warning",
  unpaid: "warning",
  pending: "warning",
  success: "success",
  mailed: "info",
  manual: "success",
  error: "danger",
  returned: "danger",
  received: "success",
  scheduled: "info",
  sent: "success",
  clean: "success",
  infected: "danger",
  rejected: "danger",
  published: "success",
  private: "info",
  review: "warning",
  queued: "info",
  processing: "info",
  failed: "danger",
  done: "success",
  committed: "success",
  dry_run: "neutral",
  rolled_back: "neutral",
};

const LABELS: Record<string, string> = {
  partially_failed: "Partially failed",
  dry_run: "Dry run",
};

export function StatusFor({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-fg-muted">—</span>;
  return <StatusPill tone={TONES[status] ?? "neutral"}>{LABELS[status] ?? humanize(status)}</StatusPill>;
}
