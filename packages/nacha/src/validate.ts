// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Independent NACHA file validator.
 *
 * Parses a file from text (it does not reuse any builder state) and checks
 * structure and control totals. It never throws on malformed input; every
 * problem is reported as a human-readable string with a 1-based line number.
 * Error messages never include account numbers.
 */
import { computeEntryHash, isNachaAllowedText, isValidRoutingNumber } from "./fields";
import {
  ADDENDA,
  BATCH_CONTROL,
  BATCH_HEADER,
  BLOCKING_FACTOR,
  ENTRY_DETAIL,
  FILE_CONTROL,
  FILE_HEADER,
  PADDING_RECORD,
  readField,
  RECORD_LENGTH,
  type FieldSpec,
} from "./layout";

export interface NachaValidationResult {
  ok: boolean;
  errors: string[];
}

const CREDIT_CODES = new Set(["22", "23", "32", "33"]);
const DEBIT_CODES = new Set(["27", "28", "37", "38"]);
const PRENOTE_CODES = new Set(["23", "28", "33", "38"]);

interface BatchAccumulator {
  headerLine: number;
  serviceClassCode: string;
  companyIdentification: string;
  odfi: string;
  batchNumber: string;
  entryAddendaCount: number;
  rdfiPrefixes: string[];
  debit: bigint;
  credit: bigint;
  lastTrace: bigint;
  /** Addenda records still expected for the most recent entry (0 or "any" after indicator=1). */
  pendingAddenda: boolean;
  lastEntrySequence: string;
  addendaSeen: number;
}

export function validateNachaFile(text: string): NachaValidationResult {
  const errors: string[] = [];
  const err = (line: number, msg: string) => errors.push(`line ${line}: ${msg}`);

  if (typeof text !== "string" || text.length === 0) {
    return { ok: false, errors: ["file is empty"] };
  }

  // Accept LF or CRLF, but not a mix; drop one trailing separator.
  const usesCrlf = text.includes("\r\n");
  let lines = text.split(usesCrlf ? "\r\n" : "\n");
  if (lines[lines.length - 1] === "") lines = lines.slice(0, -1);
  if (usesCrlf && lines.some((l) => l.includes("\n") || l.includes("\r"))) {
    errors.push("file mixes CRLF and LF line separators");
  }

  // --- per-record checks: length and character set --------------------------------
  lines.forEach((line, i) => {
    if (line.length !== RECORD_LENGTH)
      err(i + 1, `record is ${line.length} characters, expected ${RECORD_LENGTH}`);
    if (!isNachaAllowedText(line)) err(i + 1, "record contains characters outside the NACHA allowed set");
  });

  // --- block / padding ------------------------------------------------------------
  if (lines.length % BLOCKING_FACTOR !== 0) {
    errors.push(`file has ${lines.length} records, not a multiple of the blocking factor ${BLOCKING_FACTOR}`);
  }

  // Split off trailing 9-filler records. The file control record also starts with "9"
  // but is not all nines (it has a blank reserved area).
  let end = lines.length;
  while (end > 0 && lines[end - 1] === PADDING_RECORD) end--;
  const paddingCount = lines.length - end;
  if (paddingCount >= BLOCKING_FACTOR) {
    errors.push(`file has ${paddingCount} padding records; padding must only complete the final block`);
  }
  const body = lines.slice(0, end);

  // --- record order -----------------------------------------------------------------
  const first = body[0];
  if (first === undefined || first[0] !== "1") {
    errors.push("line 1: first record must be a file header (type 1)");
    return { ok: false, errors };
  }
  validateFileHeader(first, err);

  const last = body[body.length - 1];
  if (body.length < 2 || last === undefined || last[0] !== "9") {
    errors.push("file control record (type 9) not found before padding");
    return { ok: false, errors };
  }

  const fileTotals = {
    batchCount: 0,
    entryAddendaCount: 0,
    rdfiPrefixes: [] as string[],
    debit: 0n,
    credit: 0n,
  };
  let batch: BatchAccumulator | null = null;
  let previousBatchNumber = 0n;

  for (let i = 1; i < body.length - 1; i++) {
    const line = body[i]!;
    const lineNo = i + 1;
    const type = line[0];

    switch (type) {
      case "5": {
        if (batch) err(lineNo, "batch header found before the previous batch's control record");
        const scc = readField(line, BATCH_HEADER.serviceClassCode);
        if (!["200", "220", "225"].includes(scc)) err(lineNo, `invalid service class code ${scc}`);
        const sec = readField(line, BATCH_HEADER.standardEntryClassCode);
        if (!/^[A-Z]{3}$/.test(sec)) err(lineNo, "invalid standard entry class code");
        checkNumeric(line, lineNo, BATCH_HEADER.effectiveEntryDate, "effective entry date", err);
        checkNumeric(line, lineNo, BATCH_HEADER.originatingDfiIdentification, "originating DFI id", err);
        const batchNumber = readField(line, BATCH_HEADER.batchNumber);
        if (checkNumeric(line, lineNo, BATCH_HEADER.batchNumber, "batch number", err)) {
          const n = BigInt(batchNumber);
          if (n <= previousBatchNumber) err(lineNo, "batch numbers must be ascending");
          previousBatchNumber = n;
        }
        batch = {
          headerLine: lineNo,
          serviceClassCode: scc,
          companyIdentification: readField(line, BATCH_HEADER.companyIdentification),
          odfi: readField(line, BATCH_HEADER.originatingDfiIdentification),
          batchNumber,
          entryAddendaCount: 0,
          rdfiPrefixes: [],
          debit: 0n,
          credit: 0n,
          lastTrace: -1n,
          pendingAddenda: false,
          lastEntrySequence: "",
          addendaSeen: 0,
        };
        break;
      }

      case "6": {
        if (!batch) {
          err(lineNo, "entry detail record outside a batch");
          break;
        }
        if (batch.pendingAddenda && batch.addendaSeen === 0) {
          err(lineNo - 1, "entry indicates addenda but no addenda record follows");
        }
        validateEntry(line, lineNo, batch, err);
        break;
      }

      case "7": {
        if (!batch) {
          err(lineNo, "addenda record outside a batch");
          break;
        }
        if (!batch.pendingAddenda) {
          err(lineNo, "addenda record not preceded by an entry with addenda indicator 1");
        } else {
          batch.addendaSeen += 1;
          const seq = readField(line, ADDENDA.addendaSequenceNumber);
          if (seq !== String(batch.addendaSeen).padStart(4, "0"))
            err(lineNo, "addenda sequence number out of order");
          if (readField(line, ADDENDA.entryDetailSequenceNumber) !== batch.lastEntrySequence) {
            err(lineNo, "addenda entry detail sequence number does not match its entry's trace number");
          }
        }
        batch.entryAddendaCount += 1;
        break;
      }

      case "8": {
        if (!batch) {
          err(lineNo, "batch control record without a batch header");
          break;
        }
        if (batch.pendingAddenda && batch.addendaSeen === 0) {
          err(lineNo - 1, "entry indicates addenda but no addenda record follows");
        }
        if (batch.entryAddendaCount === 0) err(batch.headerLine, "batch contains no entries");
        validateBatchControl(line, lineNo, batch, err);
        fileTotals.batchCount += 1;
        fileTotals.entryAddendaCount += batch.entryAddendaCount;
        fileTotals.rdfiPrefixes.push(...batch.rdfiPrefixes);
        fileTotals.debit += batch.debit;
        fileTotals.credit += batch.credit;
        batch = null;
        break;
      }

      case "1":
        err(lineNo, "unexpected second file header");
        break;
      case "9":
        err(lineNo, "file control or padding record before the end of the file");
        break;
      default:
        err(lineNo, `unknown record type ${JSON.stringify(type ?? "")}`);
    }
  }

  if (batch) err(body.length, "last batch is missing its batch control record");

  // --- file control -------------------------------------------------------------------
  const fc = last;
  const fcLine = body.length;
  const expectNum = (spec: FieldSpec, expected: bigint | number, label: string) => {
    const raw = readField(fc, spec);
    if (!/^\d+$/.test(raw)) return err(fcLine, `file control ${label} is not numeric`);
    if (BigInt(raw) !== BigInt(expected))
      err(fcLine, `file control ${label} is ${BigInt(raw)}, expected ${expected}`);
  };
  expectNum(FILE_CONTROL.batchCount, fileTotals.batchCount, "batch count");
  expectNum(FILE_CONTROL.blockCount, Math.ceil(lines.length / BLOCKING_FACTOR), "block count");
  expectNum(FILE_CONTROL.entryAddendaCount, fileTotals.entryAddendaCount, "entry/addenda count");
  expectNum(FILE_CONTROL.entryHash, computeEntryHash(fileTotals.rdfiPrefixes), "entry hash");
  expectNum(FILE_CONTROL.totalDebitEntryDollarAmount, fileTotals.debit, "total debit amount");
  expectNum(FILE_CONTROL.totalCreditEntryDollarAmount, fileTotals.credit, "total credit amount");
  if (fc.length === RECORD_LENGTH && readField(fc, FILE_CONTROL.reserved).trim() !== "") {
    err(fcLine, "file control reserved area must be blank");
  }

  return { ok: errors.length === 0, errors };
}

type Err = (line: number, msg: string) => void;

function checkNumeric(line: string, lineNo: number, spec: FieldSpec, label: string, err: Err): boolean {
  const value = readField(line, spec);
  if (/^\d+$/.test(value) && value.length === spec.length) return true;
  err(lineNo, `${label} must be numeric`);
  return false;
}

function validateFileHeader(line: string, err: Err): void {
  const expectConst = (spec: FieldSpec, expected: string, label: string) => {
    if (readField(line, spec) !== expected) err(1, `file header ${label} must be "${expected}"`);
  };
  expectConst(FILE_HEADER.priorityCode, "01", "priority code");
  expectConst(FILE_HEADER.recordSize, "094", "record size");
  expectConst(FILE_HEADER.blockingFactor, "10", "blocking factor");
  expectConst(FILE_HEADER.formatCode, "1", "format code");
  const dest = readField(line, FILE_HEADER.immediateDestination);
  if (!/^ \d{9}$/.test(dest) || !isValidRoutingNumber(dest.slice(1))) {
    err(1, "file header immediate destination must be a blank followed by a valid 9-digit routing number");
  }
  checkNumeric(line, 1, FILE_HEADER.fileCreationDate, "file creation date", err);
  if (!/^[A-Z0-9]$/.test(readField(line, FILE_HEADER.fileIdModifier))) {
    err(1, "file ID modifier must be A-Z or 0-9");
  }
}

function validateEntry(line: string, lineNo: number, batch: BatchAccumulator, err: Err): void {
  batch.entryAddendaCount += 1;
  batch.pendingAddenda = false;
  batch.addendaSeen = 0;

  const code = readField(line, ENTRY_DETAIL.transactionCode);
  const isCredit = CREDIT_CODES.has(code);
  const isDebit = DEBIT_CODES.has(code);
  if (!isCredit && !isDebit) err(lineNo, `unsupported transaction code ${code}`);
  if (batch.serviceClassCode === "220" && isDebit) err(lineNo, "debit entry in a credits-only (220) batch");
  if (batch.serviceClassCode === "225" && isCredit) err(lineNo, "credit entry in a debits-only (225) batch");

  const rdfi = readField(line, ENTRY_DETAIL.receivingDfiIdentification);
  const check = readField(line, ENTRY_DETAIL.checkDigit);
  if (/^\d{8}$/.test(rdfi)) {
    batch.rdfiPrefixes.push(rdfi);
    if (!isValidRoutingNumber(rdfi + check))
      err(lineNo, "receiving DFI routing number fails the ABA check digit");
  } else {
    err(lineNo, "receiving DFI identification must be 8 digits");
  }

  if (readField(line, ENTRY_DETAIL.dfiAccountNumber).trim() === "")
    err(lineNo, "DFI account number is blank");

  if (checkNumeric(line, lineNo, ENTRY_DETAIL.amount, "amount", err)) {
    const amount = BigInt(readField(line, ENTRY_DETAIL.amount));
    if (PRENOTE_CODES.has(code) && amount !== 0n) err(lineNo, "prenote entry must have a zero amount");
    if (isCredit) batch.credit += amount;
    else if (isDebit) batch.debit += amount;
  }

  const indicator = readField(line, ENTRY_DETAIL.addendaRecordIndicator);
  if (indicator !== "0" && indicator !== "1") err(lineNo, "addenda record indicator must be 0 or 1");
  batch.pendingAddenda = indicator === "1";

  if (checkNumeric(line, lineNo, ENTRY_DETAIL.traceNumber, "trace number", err)) {
    const trace = readField(line, ENTRY_DETAIL.traceNumber);
    if (trace.slice(0, 8) !== batch.odfi)
      err(lineNo, "trace number must start with the batch's originating DFI id");
    const traceValue = BigInt(trace);
    if (traceValue <= batch.lastTrace) err(lineNo, "trace numbers must be ascending within a batch");
    batch.lastTrace = traceValue;
    batch.lastEntrySequence = trace.slice(8);
  }
}

function validateBatchControl(line: string, lineNo: number, batch: BatchAccumulator, err: Err): void {
  const expectNum = (spec: FieldSpec, expected: bigint | number, label: string) => {
    const raw = readField(line, spec);
    if (!/^\d+$/.test(raw)) return err(lineNo, `batch control ${label} is not numeric`);
    if (BigInt(raw) !== BigInt(expected))
      err(lineNo, `batch control ${label} is ${BigInt(raw)}, expected ${expected}`);
  };
  const expectEq = (spec: FieldSpec, expected: string, label: string) => {
    if (readField(line, spec) !== expected)
      err(lineNo, `batch control ${label} does not match the batch header`);
  };

  expectEq(BATCH_CONTROL.serviceClassCode, batch.serviceClassCode, "service class code");
  expectNum(BATCH_CONTROL.entryAddendaCount, batch.entryAddendaCount, "entry/addenda count");
  expectNum(BATCH_CONTROL.entryHash, computeEntryHash(batch.rdfiPrefixes), "entry hash");
  expectNum(BATCH_CONTROL.totalDebitEntryDollarAmount, batch.debit, "total debit amount");
  expectNum(BATCH_CONTROL.totalCreditEntryDollarAmount, batch.credit, "total credit amount");
  expectEq(BATCH_CONTROL.companyIdentification, batch.companyIdentification, "company identification");
  expectEq(BATCH_CONTROL.originatingDfiIdentification, batch.odfi, "originating DFI id");
  expectEq(BATCH_CONTROL.batchNumber, batch.batchNumber, "batch number");
}
