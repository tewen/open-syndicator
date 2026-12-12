// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Typed errors thrown by the NACHA and CSV builders.
 *
 * Messages name the offending *field* (e.g. `batches[0].entries[2].dfiAccountNumber`)
 * but never echo the value of sensitive fields such as account numbers, so an
 * error that ends up in a log does not leak banking details.
 */
export type NachaErrorCode =
  | "INVALID_ROUTING_NUMBER"
  | "INVALID_AMOUNT"
  | "AMOUNT_TOO_LARGE"
  | "FIELD_TOO_LONG"
  | "INVALID_CHARACTER"
  | "INVALID_DATE"
  | "INVALID_INPUT";

export class NachaError extends Error {
  override readonly name = "NachaError";
  readonly code: NachaErrorCode;
  /** Dotted path of the input field that failed, e.g. `header.immediateDestination`. */
  readonly field: string;

  constructor(code: NachaErrorCode, field: string, message: string) {
    super(`${field}: ${message}`);
    this.code = code;
    this.field = field;
  }
}

export type CsvErrorCode = "INVALID_AMOUNT" | "INVALID_DATE" | "INVALID_INPUT";

export class CsvExportError extends Error {
  override readonly name = "CsvExportError";
  readonly code: CsvErrorCode;
  readonly field: string;

  constructor(code: CsvErrorCode, field: string, message: string) {
    super(`${field}: ${message}`);
    this.code = code;
    this.field = field;
  }
}
