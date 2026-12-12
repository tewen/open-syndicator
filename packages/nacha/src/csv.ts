// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Check positive-pay and payment-register CSV exports.
 *
 * All builders are pure functions (no I/O, no logging). Text cells are
 * RFC 4180-escaped and guarded against CSV formula injection.
 */
import { CsvExportError } from "./errors";
import { isRealDate, type Cents } from "./fields";

/**
 * Format integer cents as a dollar string with exactly two decimals using
 * string/bigint arithmetic only (never floating point). Negative values get a
 * leading "-". No thousands separators.
 *
 *   1 → "0.01", 99 → "0.99", 100 → "1.00", 123456789 → "1234567.89"
 */
export function formatCents(cents: Cents): string {
  let value: bigint;
  if (typeof cents === "bigint") {
    value = cents;
  } else if (typeof cents === "number" && Number.isSafeInteger(cents)) {
    value = BigInt(cents);
  } else {
    throw new CsvExportError("INVALID_AMOUNT", "amountCents", "amount must be an integer number of cents");
  }
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, "0");
  const dollars = digits.slice(0, -2);
  const fraction = digits.slice(-2);
  return `${negative ? "-" : ""}${dollars}.${fraction}`;
}

/** Characters that make spreadsheet apps interpret a cell as a formula. */
const FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r"]);

/**
 * Neutralize CSV formula injection (OWASP): if a cell starts with = + - @ tab
 * or CR, prefix it with a single quote so spreadsheets treat it as text.
 */
export function guardFormula(value: string): string {
  const first = value[0];
  return first !== undefined && FORMULA_TRIGGERS.has(first) ? `'${value}` : value;
}

/** RFC 4180 quoting: wrap in double quotes (doubling embedded quotes) when the value contains " , CR or LF. */
export function quoteCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Escape a free-text cell: formula guard first, then CSV quoting. */
export function escapeCsvCell(value: string): string {
  return quoteCsv(guardFormula(value));
}

export interface CsvOptions {
  /** Row separator. Defaults to "\r\n" (RFC 4180). */
  lineSeparator?: "\n" | "\r\n";
  /** Emit a header row. Defaults to true. */
  includeHeader?: boolean;
}

/**
 * A cell is either free text (escaped + formula-guarded) or a trusted value
 * this module produced itself, such as a formatted amount (quoted only).
 */
type Cell = { text: string } | { trusted: string };

function renderCsv(header: readonly string[], rows: Cell[][], options: CsvOptions): string {
  const sep = options.lineSeparator ?? "\r\n";
  const lines: string[] = [];
  if (options.includeHeader !== false) lines.push(header.map(escapeCsvCell).join(","));
  for (const row of rows) {
    lines.push(row.map((c) => ("text" in c ? escapeCsvCell(c.text) : quoteCsv(c.trusted))).join(","));
  }
  return lines.join(sep) + sep;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new CsvExportError("INVALID_INPUT", field, "expected a string");
  return value;
}

function nonNegativeAmount(amount: Cents, field: string): string {
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) {
    throw new CsvExportError("INVALID_AMOUNT", field, "amount must be an integer number of cents");
  }
  if (typeof amount !== "number" && typeof amount !== "bigint") {
    throw new CsvExportError("INVALID_AMOUNT", field, "amount must be an integer number of cents");
  }
  if (amount < 0) throw new CsvExportError("INVALID_AMOUNT", field, "amount must not be negative");
  return formatCents(amount);
}

function isoDate(value: string, field: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m || !isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new CsvExportError("INVALID_DATE", field, "date must be a valid YYYY-MM-DD");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Positive pay
// ---------------------------------------------------------------------------

export interface PositivePayCheck {
  /** Issuing account number (or last 4, as the bank requires); exported as given. */
  accountNumber: string;
  checkNumber: string;
  /** YYYY-MM-DD */
  issueDate: string;
  amountCents: Cents;
  payeeName: string;
  void?: boolean;
}

export const POSITIVE_PAY_COLUMNS = [
  "account_number",
  "check_number",
  "issue_date",
  "amount",
  "payee_name",
  "void",
] as const;

/**
 * Build a check positive-pay CSV. Pure: account numbers are taken as input and
 * never persisted or logged by this module.
 */
export function buildPositivePayCsv(checks: readonly PositivePayCheck[], options: CsvOptions = {}): string {
  const rows = checks.map((c, i): Cell[] => {
    const p = `checks[${i}]`;
    return [
      { text: requireString(c.accountNumber, `${p}.accountNumber`) },
      { text: requireString(c.checkNumber, `${p}.checkNumber`) },
      { trusted: isoDate(c.issueDate, `${p}.issueDate`) },
      { trusted: nonNegativeAmount(c.amountCents, `${p}.amountCents`) },
      { text: requireString(c.payeeName, `${p}.payeeName`) },
      { trusted: c.void ? "Y" : "N" },
    ];
  });
  return renderCsv(POSITIVE_PAY_COLUMNS, rows, options);
}

// ---------------------------------------------------------------------------
// Payment register
// ---------------------------------------------------------------------------

export const PAYMENT_METHODS = ["ach", "check", "wire", "manual"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ["pending", "success", "mailed", "error", "manual"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface PaymentRegisterRow {
  id: string;
  payeeName: string;
  method: PaymentMethod;
  amountCents: Cents;
  status: PaymentStatus;
  providerRef?: string | null;
  /** YYYY-MM-DD */
  date: string;
}

export const PAYMENT_REGISTER_COLUMNS = [
  "id",
  "payee_name",
  "method",
  "amount",
  "status",
  "provider_ref",
  "date",
] as const;

export function buildPaymentRegisterCsv(
  payments: readonly PaymentRegisterRow[],
  options: CsvOptions = {},
): string {
  const rows = payments.map((pay, i): Cell[] => {
    const p = `payments[${i}]`;
    if (!(PAYMENT_METHODS as readonly string[]).includes(pay.method)) {
      throw new CsvExportError(
        "INVALID_INPUT",
        `${p}.method`,
        `must be one of ${PAYMENT_METHODS.join(", ")}`,
      );
    }
    if (!(PAYMENT_STATUSES as readonly string[]).includes(pay.status)) {
      throw new CsvExportError(
        "INVALID_INPUT",
        `${p}.status`,
        `must be one of ${PAYMENT_STATUSES.join(", ")}`,
      );
    }
    return [
      { text: requireString(pay.id, `${p}.id`) },
      { text: requireString(pay.payeeName, `${p}.payeeName`) },
      { trusted: pay.method },
      { trusted: nonNegativeAmount(pay.amountCents, `${p}.amountCents`) },
      { trusted: pay.status },
      { text: pay.providerRef == null ? "" : requireString(pay.providerRef, `${p}.providerRef`) },
      { trusted: isoDate(pay.date, `${p}.date`) },
    ];
  });
  return renderCsv(PAYMENT_REGISTER_COLUMNS, rows, options);
}
