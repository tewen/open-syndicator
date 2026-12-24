// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { Tx } from "@os/db";
import type { Principal } from "../policy/policy";

/** Failed or returned ACH payments, shared by distributions (outbound) and capital calls (inbound). */

export const paymentReturnBody = z
  .object({
    /** The bank's Nacha return code, when there is one (a file the bank rejected has none). */
    returnCode: z
      .string()
      .regex(/^R\d{2}$/, "Return codes look like R01")
      .optional(),
    reason: z.string().trim().min(1).max(300).optional(),
    returnedOn: z.iso.date(),
  })
  .refine((b) => b.returnCode || b.reason, "Enter the return code or a reason");
export type PaymentReturnBody = z.infer<typeof paymentReturnBody>;

const memo = (b: PaymentReturnBody) =>
  ["ACH payment returned", b.returnCode, b.reason].filter(Boolean).join(": ").slice(0, 400);

export async function markPaymentsReturned(tx: Tx, paymentIds: string[], b: PaymentReturnBody) {
  await tx`UPDATE payments SET status = 'error', failure_code = ${b.returnCode ?? null},
             failure_reason = ${b.reason ?? null}, failed_on = ${b.returnedOn}
           WHERE id = ANY(${paymentIds}::uuid[])`;
}

export interface ReversibleEntry {
  id: string;
  position_id: string;
  kind: string;
  amount_cents: bigint;
}

/**
 * Append the negative of a ledger entry on the same date. The date matters: preferred return and
 * IRR then come out as if the payment had never been made, which is what a return means.
 */
export async function reverseLedgerEntry(tx: Tx, p: Principal, entry: ReversibleEntry, b: PaymentReturnBody) {
  await tx`
    INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, method,
      source_type, source_id, payment_id, reverses_entry_id, memo, created_by)
    SELECT organization_id, position_id, kind, effective_date, -amount_cents, method, source_type, source_id,
           payment_id, id, ${memo(b)}, ${p.userId}
    FROM position_ledger_entries WHERE id = ${entry.id}`;
  if (entry.kind === "contribution") {
    await tx`UPDATE positions SET contributed_cents = contributed_cents - ${entry.amount_cents.toString()},
               unfunded_cents = greatest(commitment_cents - (contributed_cents - ${entry.amount_cents.toString()}), 0)
             WHERE id = ${entry.position_id}`;
  }
}

/** Tell every GP admin (DIST-03 AC). Like all email, it carries a link and no amounts. */
export async function notifyAdminsOfReturn(
  tx: Tx,
  p: Principal,
  target: { kind: "distribution" | "capital_call"; id: string },
) {
  const admins = await tx<{ email: string }[]>`
    SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.organization_id = ${p.organizationId} AND m.role = 'gp_admin' AND m.disabled_at IS NULL`;
  for (const a of admins) {
    await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json)
             VALUES (${p.organizationId}, ${a.email}, 'ach_payment_returned', ${tx.json(target)})`;
  }
}
