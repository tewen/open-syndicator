// SPDX-License-Identifier: AGPL-3.0-only
/**
 * @os/nacha — NACHA ACH file generation/validation, check positive-pay and
 * payment-register CSV exports for outbound distributions (spec DIST-03).
 *
 * Every builder here is a pure function. Account numbers come from the
 * provider vault at export time, are passed in, and are never persisted or
 * logged by this package.
 */
export { NachaError, CsvExportError, type NachaErrorCode, type CsvErrorCode } from "./errors";
export {
  buildNachaFile,
  isCreditTransactionCode,
  isDebitTransactionCode,
  isPrenoteTransactionCode,
  type BatchInput,
  type BuildNachaOptions,
  type EntryInput,
  type FileHeaderInput,
  type NachaFileInput,
  type SecCode,
  type ServiceClassCode,
  type TransactionCode,
} from "./build";
export { validateNachaFile, type NachaValidationResult } from "./validate";
export { computeEntryHash, isValidRoutingNumber, routingCheckDigit, type Cents } from "./fields";
export {
  ADDENDA,
  BATCH_CONTROL,
  BATCH_HEADER,
  BLOCKING_FACTOR,
  ENTRY_DETAIL,
  FILE_CONTROL,
  FILE_HEADER,
  PADDING_RECORD,
  RECORD_LENGTH,
  readField,
  type FieldSpec,
} from "./layout";
export {
  buildPaymentRegisterCsv,
  buildPositivePayCsv,
  escapeCsvCell,
  formatCents,
  guardFormula,
  PAYMENT_METHODS,
  PAYMENT_REGISTER_COLUMNS,
  PAYMENT_STATUSES,
  POSITIVE_PAY_COLUMNS,
  type CsvOptions,
  type PaymentMethod,
  type PaymentRegisterRow,
  type PaymentStatus,
  type PositivePayCheck,
} from "./csv";
