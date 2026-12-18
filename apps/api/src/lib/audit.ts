// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from "@os/db";

/**
 * Audit log writer (PLT-04). Entries are written in the same transaction as the change.
 * Sensitive values are masked before they reach the log.
 */

export interface AuditContext {
  organizationId: string;
  actorUserId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface AuditEvent {
  action: "create" | "update" | "delete" | "read_sensitive" | "export" | "login" | "state_change" | string;
  objectType: string;
  objectId?: string | null;
  diffs?: Record<string, { from?: unknown; to?: unknown }> | Record<string, unknown>;
}

/** Field names whose values never appear in the audit log, only the fact they changed. */
const SENSITIVE = /(tax_?id|ssn|ein|password|secret|token|account_?number|routing|totp|bank)/i;

export function maskDiffs(diffs: AuditEvent["diffs"]): Record<string, unknown> {
  if (!diffs) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(diffs)) {
    if (v === undefined) continue;
    if (SENSITIVE.test(k)) {
      out[k] = { changed: true, value: "[masked]" };
    } else {
      out[k] = JSON.parse(JSON.stringify(v, (_k, val) => (typeof val === "bigint" ? val.toString() : val)));
    }
  }
  return out;
}

export async function writeAudit(tx: Tx, ctx: AuditContext, e: AuditEvent): Promise<void> {
  await tx`
    INSERT INTO audit_log (organization_id, actor_user_id, action, object_type, object_id, field_diffs_json, ip, user_agent)
    VALUES (${ctx.organizationId}, ${ctx.actorUserId}, ${e.action}, ${e.objectType}, ${e.objectId ?? null},
            ${tx.json(maskDiffs(e.diffs) as never)}, ${ctx.ip}, ${ctx.userAgent})`;
}

/** Field-level diff between two plain objects (only keys present in `patch`). */
export function diff(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const d: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, to] of Object.entries(patch)) {
    const from = before[k];
    if (JSON.stringify(from, big) !== JSON.stringify(to, big)) d[k] = { from, to };
  }
  return d;
}

function big(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}
