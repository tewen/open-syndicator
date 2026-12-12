// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Field-level helpers: ABA routing validation, amount normalization, and the
 * NACHA numeric / alphanumeric padding rules.
 */
import { NachaError } from "./errors";

/** Integer cents. `number` must be a safe integer; `bigint` is accepted for very large totals. */
export type Cents = number | bigint;

/**
 * NACHA permits "alphanumeric and special characters with an EBCDIC value
 * greater than hexadecimal 3F / ASCII value greater than hexadecimal 1F", i.e.
 * printable ASCII. Non-ASCII (accented letters, emoji, etc.) and control
 * characters are rejected rather than silently transliterated.
 */
const NACHA_ALLOWED = /^[\x20-\x7E]*$/;

export function isNachaAllowedText(value: string): boolean {
  return NACHA_ALLOWED.test(value);
}

/**
 * ABA routing number check: 9 digits where
 * 3*(d1+d4+d7) + 7*(d2+d5+d8) + 1*(d3+d6+d9) ≡ 0 (mod 10).
 */
export function isValidRoutingNumber(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false;
  const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(routing[i]) * weights[i]!;
  return sum % 10 === 0;
}

/** Compute the check digit (9th digit) for an 8-digit routing prefix. */
export function routingCheckDigit(prefix8: string): string {
  if (!/^\d{8}$/.test(prefix8))
    throw new NachaError("INVALID_ROUTING_NUMBER", "routing", "prefix must be 8 digits");
  const weights = [3, 7, 1, 3, 7, 1, 3, 7];
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(prefix8[i]) * weights[i]!;
  return String((10 - (sum % 10)) % 10);
}

export function assertRoutingNumber(routing: string, field: string): void {
  if (!/^\d{9}$/.test(routing)) {
    throw new NachaError("INVALID_ROUTING_NUMBER", field, "routing number must be exactly 9 digits");
  }
  if (!isValidRoutingNumber(routing)) {
    throw new NachaError("INVALID_ROUTING_NUMBER", field, "routing number fails the ABA check digit");
  }
}

/** Normalize integer cents to bigint; reject floats, NaN, unsafe integers and negatives. */
export function toCents(amount: Cents, field: string): bigint {
  if (typeof amount === "bigint") {
    if (amount < 0n) throw new NachaError("INVALID_AMOUNT", field, "amount must not be negative");
    return amount;
  }
  if (typeof amount !== "number" || !Number.isInteger(amount)) {
    throw new NachaError("INVALID_AMOUNT", field, "amount must be an integer number of cents");
  }
  if (!Number.isSafeInteger(amount)) {
    throw new NachaError("INVALID_AMOUNT", field, "amount exceeds Number.MAX_SAFE_INTEGER; pass a bigint");
  }
  if (amount < 0) throw new NachaError("INVALID_AMOUNT", field, "amount must not be negative");
  return BigInt(amount);
}

/** Numeric field: right-justified, zero-filled. Throws AMOUNT_TOO_LARGE / FIELD_TOO_LONG on overflow. */
export function numeric(value: bigint | number | string, width: number, field: string): string {
  const text = typeof value === "string" ? value : value.toString();
  if (!/^\d+$/.test(text)) {
    throw new NachaError("INVALID_INPUT", field, "numeric field must contain digits only");
  }
  if (text.length > width) {
    const code = typeof value === "string" ? "FIELD_TOO_LONG" : "AMOUNT_TOO_LARGE";
    throw new NachaError(code, field, `value exceeds ${width}-digit field width`);
  }
  return text.padStart(width, "0");
}

export interface AlphaOptions {
  /** Truncate instead of throwing when the value is too long (used for receiver names). */
  readonly truncate?: boolean;
  /** Never include the value in error messages (account numbers). */
  readonly sensitive?: boolean;
}

/** Alphanumeric field: uppercased, left-justified, space-filled. */
export function alpha(
  value: string | undefined,
  width: number,
  field: string,
  opts: AlphaOptions = {},
): string {
  const raw = value ?? "";
  if (typeof raw !== "string") throw new NachaError("INVALID_INPUT", field, "expected a string");
  if (!isNachaAllowedText(raw)) {
    const detail = opts.sensitive ? "" : ` (${JSON.stringify(raw)})`;
    throw new NachaError(
      "INVALID_CHARACTER",
      field,
      `contains characters outside the NACHA allowed set${detail}`,
    );
  }
  let text = raw.toUpperCase();
  if (text.length > width) {
    if (!opts.truncate) {
      throw new NachaError("FIELD_TOO_LONG", field, `value is ${text.length} characters, max ${width}`);
    }
    text = text.slice(0, width);
  }
  return text.padEnd(width, " ");
}

/** "YYYY-MM-DD" → "YYMMDD", validating that the date exists. */
export function yymmdd(isoDate: string, field: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match || !isRealDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new NachaError("INVALID_DATE", field, "date must be a valid YYYY-MM-DD");
  }
  return `${match[1]!.slice(2)}${match[2]}${match[3]}`;
}

/** "HHMM" or "HH:MM" → "HHMM". */
export function hhmm(time: string, field: string): string {
  const match = /^(\d{2}):?(\d{2})$/.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new NachaError("INVALID_DATE", field, "time must be HHMM or HH:MM (24-hour)");
  }
  return `${match[1]}${match[2]}`;
}

export function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/**
 * Entry hash: sum of the 8-digit RDFI identifications (routing number without
 * the check digit), keeping only the rightmost 10 digits.
 */
export function computeEntryHash(rdfiPrefixes: Iterable<string>): bigint {
  let sum = 0n;
  for (const prefix of rdfiPrefixes) sum += BigInt(prefix);
  return sum % 10_000_000_000n;
}
