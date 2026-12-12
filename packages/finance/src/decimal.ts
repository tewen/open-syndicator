// SPDX-License-Identifier: AGPL-3.0-only
import DecimalJs from "decimal.js";

/**
 * Arbitrary-precision decimal used for all financial math (spec §5 "Global rules").
 * A private clone so that no other code can change its precision or rounding mode.
 */
export const D = DecimalJs.clone({ precision: 60, rounding: DecimalJs.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export const ZERO = new D(0);
export const ONE = new D(1);

/** Integer cents → Decimal cents. */
export function dec(v: bigint | number | string | Dec): Dec {
  if (typeof v === "bigint") return new D(v.toString());
  return new D(v);
}

/** Decimal cents that are already integral → bigint. Throws if not an integer. */
export function toCents(v: Dec): bigint {
  if (!v.isInteger()) throw new Error(`Expected integral cents, got ${v.toString()}`);
  return BigInt(v.toFixed(0));
}

export function sum(values: Iterable<Dec>): Dec {
  let s = ZERO;
  for (const v of values) s = s.plus(v);
  return s;
}

export function decMin(a: Dec, b: Dec): Dec {
  return a.lessThan(b) ? a : b;
}

export function decMax(a: Dec, b: Dec): Dec {
  return a.greaterThan(b) ? a : b;
}

/** Format integer cents as a dollar string, e.g. 12345n → "123.45". No floats involved. */
export function formatCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}

/** Parse a dollar string ("1,234.5", "$100") into integer cents. Rejects more than 2 decimals. */
export function parseDollars(input: string): bigint {
  const cleaned = input.trim().replace(/[$,\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) throw new Error(`Invalid dollar amount: ${input}`);
  return toCents(new D(cleaned).times(100));
}
