// SPDX-License-Identifier: AGPL-3.0-only
/**
 * NACHA ACH file builder for outbound distribution payments (spec DIST-03).
 *
 * SECURITY: account numbers are pulled from the payment-provider vault at
 * export time and are never persisted. `buildNachaFile` is therefore a pure
 * function: it takes account numbers as input, returns the file as a string,
 * performs no I/O, and never logs. Errors name the failing field but never
 * include an account number. Callers must not persist or log the returned
 * string or the input objects.
 */
import { NachaError } from "./errors";
import {
  alpha,
  assertRoutingNumber,
  computeEntryHash,
  hhmm,
  numeric,
  toCents,
  yymmdd,
  type Cents,
} from "./fields";
import {
  ADDENDA,
  BATCH_CONTROL,
  BATCH_HEADER,
  BLOCKING_FACTOR,
  composeRecord,
  ENTRY_DETAIL,
  FILE_CONTROL,
  FILE_HEADER,
  PADDING_RECORD,
} from "./layout";

/** 200 = mixed debits and credits, 220 = credits only, 225 = debits only. */
export type ServiceClassCode = 200 | 220 | 225;
export type SecCode = "PPD" | "CCD";

/**
 * 22 checking credit, 23 checking credit prenote, 27 checking debit, 28 checking debit prenote,
 * 32 savings credit, 33 savings credit prenote, 37 savings debit, 38 savings debit prenote.
 */
export type TransactionCode = 22 | 23 | 27 | 28 | 32 | 33 | 37 | 38;

const CREDIT_CODES: ReadonlySet<number> = new Set([22, 23, 32, 33]);
const DEBIT_CODES: ReadonlySet<number> = new Set([27, 28, 37, 38]);
const PRENOTE_CODES: ReadonlySet<number> = new Set([23, 28, 33, 38]);

export function isCreditTransactionCode(code: number): boolean {
  return CREDIT_CODES.has(code);
}
export function isDebitTransactionCode(code: number): boolean {
  return DEBIT_CODES.has(code);
}
export function isPrenoteTransactionCode(code: number): boolean {
  return PRENOTE_CODES.has(code);
}

export interface FileHeaderInput {
  /** 9-digit routing number of the receiving point (your bank / ACH operator). Emitted as " " + routing. */
  immediateDestination: string;
  /**
   * Your origin id as assigned by the bank: a 9-digit routing number (emitted as " " + routing)
   * or a 10-character company id (often "1" + EIN), emitted as given.
   */
  immediateOrigin: string;
  immediateDestinationName: string;
  immediateOriginName: string;
  /** YYYY-MM-DD. Passed in (not read from the clock) so the builder stays pure and deterministic. */
  fileCreationDate: string;
  /** HHMM or HH:MM, 24-hour. */
  fileCreationTime: string;
  /** A-Z or 0-9. Defaults to "A". */
  fileIdModifier?: string;
  /** Up to 8 characters, optional. */
  referenceCode?: string;
}

export interface EntryInput {
  transactionCode: TransactionCode;
  /** 9-digit RDFI routing number including check digit. */
  receivingDfiRouting: string;
  /** Up to 17 characters. Sensitive: never logged or echoed in errors. */
  dfiAccountNumber: string;
  /** Integer cents. Prenote entries must be 0. */
  amountCents: Cents;
  /** Up to 15 characters (PPD: individual id; CCD: identification number). */
  individualId?: string;
  /** PPD: individual name; CCD: receiving company name. Truncated to 22 characters. */
  receiverName: string;
  /** 2 characters, optional. */
  discretionaryData?: string;
  /** Optional single "05" addenda (payment related information, up to 80 chars). */
  addendaInfo?: string;
}

export interface BatchInput {
  serviceClassCode: ServiceClassCode;
  secCode: SecCode;
  /** Up to 16 characters. */
  companyName: string;
  /** Up to 20 characters, optional. */
  companyDiscretionaryData?: string;
  /** Exactly as assigned by the ODFI, up to 10 characters (commonly "1" + EIN). */
  companyIdentification: string;
  /** Up to 10 characters, e.g. "DISTRIB". */
  companyEntryDescription: string;
  /** Up to 6 characters, optional (e.g. "DEC 26"). */
  companyDescriptiveDate?: string;
  /** YYYY-MM-DD. */
  effectiveEntryDate: string;
  /** First 8 digits of the ODFI routing number. Also prefixes every trace number. */
  originatingDfiId: string;
  /** Defaults to the 1-based position of the batch in the file. Must be ascending. */
  batchNumber?: number;
  entries: EntryInput[];
}

export interface NachaFileInput {
  header: FileHeaderInput;
  batches: BatchInput[];
}

export interface BuildNachaOptions {
  /** Record separator. Defaults to "\n". Some banks require "\r\n". */
  lineSeparator?: "\n" | "\r\n";
  /** Append a separator after the last record. Defaults to true. */
  trailingNewline?: boolean;
}

interface Totals {
  entryAddendaCount: number;
  rdfiPrefixes: string[];
  debit: bigint;
  credit: bigint;
}

const MAX_TOTAL = 10n ** 12n; // 12-digit total fields

/**
 * Build a NACHA ACH file. Pure: no I/O, no logging, no clock access.
 * See the module comment for account-number handling.
 *
 * @throws NachaError on any invalid input.
 */
export function buildNachaFile(input: NachaFileInput, options: BuildNachaOptions = {}): string {
  const separator = options.lineSeparator ?? "\n";
  if (separator !== "\n" && separator !== "\r\n") {
    throw new NachaError("INVALID_INPUT", "options.lineSeparator", 'must be "\\n" or "\\r\\n"');
  }
  if (!input.batches || input.batches.length === 0) {
    throw new NachaError("INVALID_INPUT", "batches", "a file must contain at least one batch");
  }

  const records: string[] = [buildFileHeader(input.header)];
  const fileTotals: Totals = { entryAddendaCount: 0, rdfiPrefixes: [], debit: 0n, credit: 0n };

  // Trace sequence numbers are unique and ascending across the whole file.
  let traceSequence = 0;
  let previousBatchNumber = 0;

  input.batches.forEach((batch, batchIndex) => {
    const path = `batches[${batchIndex}]`;
    const batchNumber = batch.batchNumber ?? batchIndex + 1;
    if (!Number.isInteger(batchNumber) || batchNumber < 1 || batchNumber <= previousBatchNumber) {
      throw new NachaError(
        "INVALID_INPUT",
        `${path}.batchNumber`,
        "batch numbers must be positive integers in ascending order",
      );
    }
    previousBatchNumber = batchNumber;

    const header = buildBatchHeader(batch, batchNumber, path); // validates originatingDfiId is 8 digits
    const odfi = batch.originatingDfiId;
    if (!batch.entries || batch.entries.length === 0) {
      throw new NachaError("INVALID_INPUT", `${path}.entries`, "a batch must contain at least one entry");
    }

    records.push(header);
    const totals: Totals = { entryAddendaCount: 0, rdfiPrefixes: [], debit: 0n, credit: 0n };

    batch.entries.forEach((entry, entryIndex) => {
      traceSequence += 1;
      const entryRecords = buildEntry(
        entry,
        batch.serviceClassCode,
        odfi,
        traceSequence,
        `${path}.entries[${entryIndex}]`,
        totals,
      );
      records.push(...entryRecords);
    });

    if (totals.debit >= MAX_TOTAL || totals.credit >= MAX_TOTAL) {
      throw new NachaError("AMOUNT_TOO_LARGE", path, "batch total exceeds the 12-digit control field");
    }

    records.push(
      composeRecord(BATCH_CONTROL, {
        recordTypeCode: "8",
        serviceClassCode: String(batch.serviceClassCode),
        entryAddendaCount: numeric(totals.entryAddendaCount, 6, `${path}.entryAddendaCount`),
        entryHash: numeric(computeEntryHash(totals.rdfiPrefixes), 10, `${path}.entryHash`),
        totalDebitEntryDollarAmount: numeric(totals.debit, 12, `${path}.totalDebit`),
        totalCreditEntryDollarAmount: numeric(totals.credit, 12, `${path}.totalCredit`),
        companyIdentification: alpha(batch.companyIdentification, 10, `${path}.companyIdentification`),
        messageAuthenticationCode: " ".repeat(19),
        reserved: " ".repeat(6),
        originatingDfiIdentification: odfi,
        batchNumber: numeric(batchNumber, 7, `${path}.batchNumber`),
      }),
    );

    fileTotals.entryAddendaCount += totals.entryAddendaCount;
    fileTotals.rdfiPrefixes.push(...totals.rdfiPrefixes);
    fileTotals.debit += totals.debit;
    fileTotals.credit += totals.credit;
  });

  if (traceSequence > 9_999_999) {
    throw new NachaError("INVALID_INPUT", "batches", "too many entries for 7-digit trace sequence numbers");
  }
  if (fileTotals.debit >= MAX_TOTAL || fileTotals.credit >= MAX_TOTAL) {
    throw new NachaError("AMOUNT_TOO_LARGE", "batches", "file total exceeds the 12-digit control field");
  }

  // Records so far + the file control record determine the block count.
  const recordCountWithControl = records.length + 1;
  const blockCount = Math.ceil(recordCountWithControl / BLOCKING_FACTOR);

  records.push(
    composeRecord(FILE_CONTROL, {
      recordTypeCode: "9",
      batchCount: numeric(input.batches.length, 6, "batchCount"),
      blockCount: numeric(blockCount, 6, "blockCount"),
      entryAddendaCount: numeric(fileTotals.entryAddendaCount, 8, "entryAddendaCount"),
      entryHash: numeric(computeEntryHash(fileTotals.rdfiPrefixes), 10, "entryHash"),
      totalDebitEntryDollarAmount: numeric(fileTotals.debit, 12, "totalDebit"),
      totalCreditEntryDollarAmount: numeric(fileTotals.credit, 12, "totalCredit"),
      reserved: " ".repeat(39),
    }),
  );

  // Pad the final block with 9-filled records.
  while (records.length % BLOCKING_FACTOR !== 0) records.push(PADDING_RECORD);

  const body = records.join(separator);
  return options.trailingNewline === false ? body : body + separator;
}

function buildFileHeader(h: FileHeaderInput): string {
  const p = "header";
  assertRoutingNumber(h.immediateDestination, `${p}.immediateDestination`);

  let origin: string;
  if (/^\d{9}$/.test(h.immediateOrigin)) {
    origin = ` ${h.immediateOrigin}`;
  } else if (/^[0-9A-Za-z]{10}$/.test(h.immediateOrigin)) {
    origin = h.immediateOrigin.toUpperCase();
  } else {
    throw new NachaError(
      "INVALID_INPUT",
      `${p}.immediateOrigin`,
      "must be a 9-digit routing number or a 10-character id",
    );
  }

  const modifier = h.fileIdModifier ?? "A";
  if (!/^[A-Za-z0-9]$/.test(modifier)) {
    throw new NachaError("INVALID_INPUT", `${p}.fileIdModifier`, "must be a single character A-Z or 0-9");
  }

  return composeRecord(FILE_HEADER, {
    recordTypeCode: "1",
    priorityCode: "01",
    immediateDestination: ` ${h.immediateDestination}`,
    immediateOrigin: origin,
    fileCreationDate: yymmdd(h.fileCreationDate, `${p}.fileCreationDate`),
    fileCreationTime: hhmm(h.fileCreationTime, `${p}.fileCreationTime`),
    fileIdModifier: modifier.toUpperCase(),
    recordSize: "094",
    blockingFactor: "10",
    formatCode: "1",
    immediateDestinationName: alpha(h.immediateDestinationName, 23, `${p}.immediateDestinationName`),
    immediateOriginName: alpha(h.immediateOriginName, 23, `${p}.immediateOriginName`),
    referenceCode: alpha(h.referenceCode, 8, `${p}.referenceCode`),
  });
}

function buildBatchHeader(b: BatchInput, batchNumber: number, p: string): string {
  if (b.serviceClassCode !== 200 && b.serviceClassCode !== 220 && b.serviceClassCode !== 225) {
    throw new NachaError("INVALID_INPUT", `${p}.serviceClassCode`, "must be 200, 220 or 225");
  }
  if (b.secCode !== "PPD" && b.secCode !== "CCD") {
    throw new NachaError("INVALID_INPUT", `${p}.secCode`, "must be PPD or CCD");
  }
  if (!b.companyEntryDescription || b.companyEntryDescription.trim() === "") {
    throw new NachaError("INVALID_INPUT", `${p}.companyEntryDescription`, "is required");
  }
  if (!b.companyIdentification || b.companyIdentification.trim() === "") {
    throw new NachaError("INVALID_INPUT", `${p}.companyIdentification`, "is required");
  }
  if (!/^\d{8}$/.test(b.originatingDfiId)) {
    throw new NachaError("INVALID_INPUT", `${p}.originatingDfiId`, "must be exactly 8 digits");
  }

  return composeRecord(BATCH_HEADER, {
    recordTypeCode: "5",
    serviceClassCode: String(b.serviceClassCode),
    companyName: alpha(b.companyName, 16, `${p}.companyName`),
    companyDiscretionaryData: alpha(b.companyDiscretionaryData, 20, `${p}.companyDiscretionaryData`),
    companyIdentification: alpha(b.companyIdentification, 10, `${p}.companyIdentification`),
    standardEntryClassCode: b.secCode,
    companyEntryDescription: alpha(b.companyEntryDescription, 10, `${p}.companyEntryDescription`),
    companyDescriptiveDate: alpha(b.companyDescriptiveDate, 6, `${p}.companyDescriptiveDate`),
    effectiveEntryDate: yymmdd(b.effectiveEntryDate, `${p}.effectiveEntryDate`),
    settlementDate: "   ",
    originatorStatusCode: "1",
    originatingDfiIdentification: b.originatingDfiId,
    batchNumber: numeric(batchNumber, 7, `${p}.batchNumber`),
  });
}

function buildEntry(
  e: EntryInput,
  serviceClassCode: ServiceClassCode,
  odfi: string,
  traceSequence: number,
  p: string,
  totals: Totals,
): string[] {
  const code = e.transactionCode;
  const isCredit = CREDIT_CODES.has(code);
  const isDebit = DEBIT_CODES.has(code);
  if (!isCredit && !isDebit) {
    throw new NachaError(
      "INVALID_INPUT",
      `${p}.transactionCode`,
      "must be one of 22, 23, 27, 28, 32, 33, 37, 38",
    );
  }
  if (serviceClassCode === 220 && isDebit) {
    throw new NachaError(
      "INVALID_INPUT",
      `${p}.transactionCode`,
      "debit entry in a credits-only (220) batch",
    );
  }
  if (serviceClassCode === 225 && isCredit) {
    throw new NachaError(
      "INVALID_INPUT",
      `${p}.transactionCode`,
      "credit entry in a debits-only (225) batch",
    );
  }

  assertRoutingNumber(e.receivingDfiRouting, `${p}.receivingDfiRouting`);

  const accountField = `${p}.dfiAccountNumber`;
  if (typeof e.dfiAccountNumber !== "string" || e.dfiAccountNumber.trim() === "") {
    throw new NachaError("INVALID_INPUT", accountField, "account number is required");
  }
  if (e.dfiAccountNumber.length > 17) {
    throw new NachaError("FIELD_TOO_LONG", accountField, "account number exceeds 17 characters");
  }
  const account = alpha(e.dfiAccountNumber, 17, accountField, { sensitive: true });

  const amount = toCents(e.amountCents, `${p}.amountCents`);
  if (PRENOTE_CODES.has(code) && amount !== 0n) {
    throw new NachaError("INVALID_AMOUNT", `${p}.amountCents`, "prenote entries must have a zero amount");
  }
  const amountField = numeric(amount, 10, `${p}.amountCents`);

  if (!e.receiverName || e.receiverName.trim() === "") {
    throw new NachaError("INVALID_INPUT", `${p}.receiverName`, "is required");
  }

  const rdfiPrefix = e.receivingDfiRouting.slice(0, 8);
  const sequence = numeric(traceSequence, 7, `${p}.traceSequence`);
  const hasAddenda = e.addendaInfo !== undefined && e.addendaInfo !== "";

  const records = [
    composeRecord(ENTRY_DETAIL, {
      recordTypeCode: "6",
      transactionCode: String(code),
      receivingDfiIdentification: rdfiPrefix,
      checkDigit: e.receivingDfiRouting.slice(8),
      dfiAccountNumber: account,
      amount: amountField,
      individualIdentificationNumber: alpha(e.individualId, 15, `${p}.individualId`),
      individualName: alpha(e.receiverName, 22, `${p}.receiverName`, { truncate: true }),
      discretionaryData: alpha(e.discretionaryData, 2, `${p}.discretionaryData`),
      addendaRecordIndicator: hasAddenda ? "1" : "0",
      traceNumber: odfi + sequence,
    }),
  ];

  if (hasAddenda) {
    records.push(
      composeRecord(ADDENDA, {
        recordTypeCode: "7",
        addendaTypeCode: "05",
        paymentRelatedInformation: alpha(e.addendaInfo, 80, `${p}.addendaInfo`),
        addendaSequenceNumber: "0001",
        entryDetailSequenceNumber: sequence,
      }),
    );
  }

  totals.entryAddendaCount += records.length;
  totals.rdfiPrefixes.push(rdfiPrefix);
  if (isCredit) totals.credit += amount;
  else totals.debit += amount;

  return records;
}
