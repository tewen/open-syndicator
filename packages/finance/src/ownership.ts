// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, ZERO, sum } from "./decimal";

export interface OwnershipPosition {
  id: string;
  classId: string;
  units: Dec | string;
}

export interface OwnershipClass {
  id: string;
  /** Fraction of the project owned by the class, e.g. "0.70". */
  classOwnershipPct: Dec | string;
}

export interface OwnershipRow {
  positionId: string;
  classShare: Dec;
  projectPct: Dec;
}

/** Percentages are stored as fractions to 8 decimals (spec §5.3: "Store percentages to 8 decimals"). */
export const PCT_STORE_DP = 8;
export const PCT_DISPLAY_DP = 4;

/**
 * class_share_i = units_i / Σ units in class
 * project_pct_i = class_share_i × class_ownership_pct
 * Results are exact; round with `storePct` / `displayPct` at the edges.
 */
export function computeOwnership(
  classes: readonly OwnershipClass[],
  positions: readonly OwnershipPosition[],
): OwnershipRow[] {
  const classPct = new Map(classes.map((c) => [c.id, new D(c.classOwnershipPct)]));
  const unitsByClass = new Map<string, Dec>();
  for (const p of positions) {
    if (!classPct.has(p.classId)) throw new Error(`Unknown class ${p.classId}`);
    unitsByClass.set(p.classId, (unitsByClass.get(p.classId) ?? ZERO).plus(new D(p.units)));
  }
  return positions.map((p) => {
    const classUnits = unitsByClass.get(p.classId)!;
    const classShare = classUnits.isZero() ? ZERO : new D(p.units).dividedBy(classUnits);
    return { positionId: p.id, classShare, projectPct: classShare.times(classPct.get(p.classId)!) };
  });
}

/** True when class ownership percentages sum to exactly 100% (CAP-01 reconciliation). */
export function classesReconcile(classes: readonly OwnershipClass[]): boolean {
  return sum(classes.map((c) => new D(c.classOwnershipPct))).equals(1);
}

export function storePct(fraction: Dec): string {
  return fraction.toDecimalPlaces(PCT_STORE_DP, D.ROUND_HALF_UP).toFixed(PCT_STORE_DP);
}

/** Fraction → display percent string with 4 decimals, e.g. 0.42 → "42.0000%". */
export function displayPct(fraction: Dec): string {
  return `${fraction.times(100).toDecimalPlaces(PCT_DISPLAY_DP, D.ROUND_HALF_UP).toFixed(PCT_DISPLAY_DP)}%`;
}
