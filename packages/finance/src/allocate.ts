// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, ZERO, sum, toCents } from "./decimal";

/**
 * Round exact decimal cent amounts to integer cents so that the result sums exactly to `target`
 * (default: the exact total rounded half-up), using the largest remainder method (spec §5).
 *
 * Inputs must already be in tie-break order: callers sort by earliest effective_date, then lowest
 * position ID. When two remainders are equal, the earlier item gets the extra cent (test W6).
 */
export function roundLargestRemainder(exact: readonly Dec[], target?: bigint): bigint[] {
  if (exact.length === 0) {
    if (target !== undefined && target !== 0n) throw new Error("Cannot allocate a non-zero total to nothing");
    return [];
  }
  const total = target ?? toCents(sum(exact).toDecimalPlaces(0, D.ROUND_HALF_UP));
  const floors = exact.map((v) => v.floor());
  const result = floors.map(toCents);
  let diff = total - result.reduce((a, b) => a + b, 0n);

  // Indices ordered by fractional remainder, largest first; stable for ties (keeps input order).
  const byRemainder = exact
    .map((v, i) => ({ i, rem: v.minus(floors[i]!) }))
    .sort((a, b) => b.rem.comparedTo(a.rem) || a.i - b.i);

  if (diff < 0n) {
    // Only possible when an explicit target is below the floored sum; take cents from the
    // smallest remainders, latest items first.
    const bySmallest = [...byRemainder].reverse();
    for (let k = 0; diff < 0n; k = (k + 1) % bySmallest.length) {
      result[bySmallest[k]!.i]! -= 1n;
      diff += 1n;
    }
    return result;
  }
  for (let k = 0; diff > 0n; k = (k + 1) % byRemainder.length) {
    result[byRemainder[k]!.i]! += 1n;
    diff -= 1n;
  }
  return result;
}

/**
 * Split integer `totalCents` across weights, pro rata, rounding with the largest remainder method.
 * Zero total weight is only allowed for a zero total.
 */
export function allocateProRata(totalCents: bigint, weights: readonly Dec[]): bigint[] {
  return roundLargestRemainder(proRataExact(new D(totalCents.toString()), weights), totalCents);
}

/** Exact (unrounded) pro-rata split of a decimal amount. */
export function proRataExact(amount: Dec, weights: readonly Dec[]): Dec[] {
  const totalWeight = sum(weights);
  if (totalWeight.isZero()) {
    if (amount.isZero()) return weights.map(() => ZERO);
    throw new Error("Cannot allocate across zero total weight");
  }
  if (weights.some((w) => w.isNegative())) throw new Error("Weights must be non-negative");
  return weights.map((w) => amount.times(w).dividedBy(totalWeight));
}
