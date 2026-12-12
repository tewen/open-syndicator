// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Money helpers. Money is always integer cents carried as a decimal *string* (e.g. "1000000" for
 * $10,000.00). These helpers only do string math: no JS floats, no Number() on amounts.
 */

const CENTS_RE = /^-?\d+$/;

export function isCentsString(value: string): boolean {
  return CENTS_RE.test(value);
}

/** Strip leading zeros, keeping a single "0". */
function trimLeadingZeros(digits: string): string {
  const trimmed = digits.replace(/^0+/, "");
  return trimmed === "" ? "0" : trimmed;
}

/** Insert thousands separators into a string of digits. */
export function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Parse user-entered dollars ("1,234.5", "$ 1000", "0.07") into integer cents as a string.
 * Returns null when the input is not a valid non-negative dollar amount with at most 2 decimals.
 * An empty input returns "" so callers can distinguish "blank" from "invalid".
 */
export function parseDollarsToCents(input: string, opts: { allowNegative?: boolean } = {}): string | null {
  let s = input.trim().replace(/[\s,$]/g, "");
  if (s === "") return "";
  let negative = false;
  if (s.startsWith("-")) {
    if (!opts.allowNegative) return null;
    negative = true;
    s = s.slice(1);
  }
  const m = /^(\d*)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const whole = m[1] ?? "";
  const frac = m[2] ?? "";
  if (whole === "" && frac === "") return null;
  const cents = trimLeadingZeros(whole + frac.padEnd(2, "0"));
  return negative && cents !== "0" ? `-${cents}` : cents;
}

/** Format integer cents (string) as dollars without the currency symbol: "123456" -> "1,234.56". */
export function centsToDollarString(cents: string, opts: { grouping?: boolean } = {}): string {
  if (!isCentsString(cents)) throw new Error(`Invalid cents value: ${cents}`);
  const negative = cents.startsWith("-");
  const digits = trimLeadingZeros(negative ? cents.slice(1) : cents).padStart(3, "0");
  const whole = trimLeadingZeros(digits.slice(0, -2));
  const frac = digits.slice(-2);
  const body = `${opts.grouping === false ? whole : groupThousands(whole)}.${frac}`;
  return negative && /[1-9]/.test(digits) ? `-${body}` : body;
}

/** Format integer cents (string) for display: "123456" -> "$1,234.56", "-500" -> "-$5.00". */
export function formatCents(
  cents: string,
  opts: { currencySymbol?: string; wholeDollars?: boolean } = {},
): string {
  const symbol = opts.currencySymbol ?? "$";
  let text = centsToDollarString(cents);
  const negative = text.startsWith("-");
  if (negative) text = text.slice(1);
  if (opts.wholeDollars) text = text.replace(/\.\d{2}$/, "");
  return `${negative ? "-" : ""}${symbol}${text}`;
}

/** Compare two cents strings exactly (BigInt, never floats). Returns -1, 0 or 1. */
export function compareCents(a: string, b: string): -1 | 0 | 1 {
  if (!isCentsString(a) || !isCentsString(b)) throw new Error("Invalid cents value");
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
