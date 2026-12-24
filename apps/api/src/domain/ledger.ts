// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from "@os/db";
import type { LedgerEntry } from "@os/finance";
import type { Principal } from "../policy/policy";

/**
 * Ownership and capital change only through ledger events (CAP-01 rule). This helper appends the
 * entry and updates the position's cached balances in the same transaction.
 */
export type LedgerKind = "contribution" | "return_of_capital" | "pref_paid" | "profit";

export async function appendLedger(
  tx: Tx,
  p: Principal,
  e: {
    positionId: string;
    kind: LedgerKind;
    date: string;
    amountCents: bigint;
    method?: string | null;
    sourceType: string;
    sourceId: string;
    memo?: string | null;
    /** The payment that moved the money, so a returned payment can find its entry. */
    paymentId?: string | null;
  },
): Promise<void> {
  if (e.amountCents <= 0n) return;
  await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, method, source_type, source_id, memo, payment_id, created_by)
           VALUES (${p.organizationId}, ${e.positionId}, ${e.kind}, ${e.date}, ${e.amountCents.toString()}, ${e.method ?? null},
                   ${e.sourceType}, ${e.sourceId}, ${e.memo ?? null}, ${e.paymentId ?? null}, ${p.userId})`;
  if (e.kind === "contribution") {
    const [pos] = await tx<{ unfunded_cents: bigint }[]>`
      UPDATE positions SET contributed_cents = contributed_cents + ${e.amountCents.toString()},
                           unfunded_cents = greatest(unfunded_cents - ${e.amountCents.toString()}, 0)
      WHERE id = ${e.positionId} RETURNING unfunded_cents`;
    if (!pos) throw new Error(`Position ${e.positionId} not found`);
  }
}

/** Load ledgers for the waterfall engine, keyed by position. */
export async function loadLedgers(
  tx: Tx,
  positionIds: string[],
  asOf: string,
): Promise<Map<string, LedgerEntry[]>> {
  const rows = await tx<
    { position_id: string; kind: string; effective_date: string; amount_cents: bigint }[]
  >`
    SELECT position_id, kind, effective_date::text, amount_cents FROM position_ledger_entries l
    WHERE position_id = ANY(${positionIds}::uuid[]) AND effective_date <= ${asOf}
      -- A returned payment never happened: leave out both the entry and its reversal.
      AND reverses_entry_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM position_ledger_entries x WHERE x.reverses_entry_id = l.id)
      AND kind IN ('contribution', 'return_of_capital', 'pref_paid', 'profit')
    ORDER BY effective_date, created_at`;
  const out = new Map<string, LedgerEntry[]>(positionIds.map((id) => [id, []]));
  for (const r of rows) {
    out
      .get(r.position_id)!
      .push({ date: r.effective_date, kind: r.kind as LedgerEntry["kind"], amount: r.amount_cents });
  }
  return out;
}
