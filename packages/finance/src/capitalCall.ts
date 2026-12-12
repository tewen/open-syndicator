// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, sum } from "./decimal";
import { proRataExact, roundLargestRemainder } from "./allocate";

export interface CallPosition {
  id: string;
  commitmentCents: bigint;
  unfundedCents: bigint;
}

export type CapitalCallSpec =
  | { mode: "fixed_amount"; totalCents: bigint }
  /** pct as a decimal string, e.g. "0.25" for 25%. */
  | { mode: "pct_of_unfunded"; pct: string };

export interface CallLine {
  positionId: string;
  amountCents: bigint;
  unfundedAfterCents: bigint;
}

/**
 * Allocate a capital call across positions (spec §5.2, CAP-02).
 * Positions must be passed in tie-break order (earliest effective_date, then lowest ID).
 *
 * fixed_amount:    line_i = total × commitment_i / Σ commitments
 * pct_of_unfunded: line_i = pct × unfunded_i
 * Lines are rounded with the largest remainder method and always sum to the call total.
 * No line may exceed the position's unfunded commitment.
 */
export function allocateCapitalCall(positions: readonly CallPosition[], spec: CapitalCallSpec): CallLine[] {
  let exact: Dec[];
  let target: bigint | undefined;
  if (spec.mode === "fixed_amount") {
    if (spec.totalCents < 0n) throw new Error("Call total must be non-negative");
    exact = proRataExact(
      new D(spec.totalCents.toString()),
      positions.map((p) => new D(p.commitmentCents.toString())),
    );
    target = spec.totalCents;
  } else {
    const pct = new D(spec.pct);
    if (pct.isNegative() || pct.greaterThan(1)) throw new Error("pct must be between 0 and 1");
    exact = positions.map((p) => pct.times(p.unfundedCents.toString()));
  }
  const totalUnfunded = sum(positions.map((p) => new D(p.unfundedCents.toString())));
  if (target !== undefined && totalUnfunded.lessThan(target.toString())) {
    throw new Error("Call total exceeds total unfunded commitments");
  }
  const rounded = roundLargestRemainder(exact, target);
  return positions.map((p, i) => {
    const amount = rounded[i]!;
    if (amount > p.unfundedCents) {
      throw new Error(`Call line for position ${p.id} exceeds its unfunded commitment`);
    }
    return { positionId: p.id, amountCents: amount, unfundedAfterCents: p.unfundedCents - amount };
  });
}
