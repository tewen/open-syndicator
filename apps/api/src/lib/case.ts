// SPDX-License-Identifier: AGPL-3.0-only
/**
 * API responses use camelCase. Database rows come back in snake_case, so routes that return rows
 * directly pass them through camelRow. Only top-level keys are renamed: nested JSON (waterfall
 * tiers, candidates) is already camelCase, and some nested objects are keyed by data (audit diffs).
 */
export const toCamel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function camelRow(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [toCamel(k), v]));
}

export const camelRows = (rows: readonly object[]) => rows.map(camelRow);
