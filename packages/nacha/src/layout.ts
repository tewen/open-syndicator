// SPDX-License-Identifier: AGPL-3.0-only
/**
 * NACHA record layouts.
 *
 * Positions are 1-based and inclusive, exactly as printed in the NACHA
 * Operating Rules (Appendix Three, "ACH Record Format Specifications"), so
 * they can be checked against the spec line by line. Every record is 94
 * characters; `defineLayout` asserts at module load that each layout's fields
 * are contiguous and sum to 94.
 *
 * Field kinds:
 *  - "N"  numeric: right-justified, zero-filled
 *  - "A"  alphanumeric: left-justified, space-filled, uppercased
 *  - "C"  constant / pre-formatted (record type codes, routing with leading blank, etc.)
 *
 * The same tables drive both the builder (`composeRecord`) and the
 * independent validator (`readField`).
 */

export const RECORD_LENGTH = 94;
export const BLOCKING_FACTOR = 10;

export type FieldKind = "N" | "A" | "C";

export interface FieldSpec {
  /** 1-based start position (inclusive), as in the NACHA spec. */
  readonly start: number;
  readonly length: number;
  readonly kind: FieldKind;
}

const f = (start: number, length: number, kind: FieldKind): FieldSpec => ({ start, length, kind });

type Layout = Readonly<Record<string, FieldSpec>>;

function defineLayout<L extends Layout>(name: string, layout: L): L {
  const fields = Object.values(layout).sort((a, b) => a.start - b.start);
  let expected = 1;
  for (const field of fields) {
    if (field.start !== expected) {
      throw new Error(`NACHA layout ${name} is not contiguous at position ${expected}`);
    }
    expected += field.length;
  }
  if (expected - 1 !== RECORD_LENGTH) {
    throw new Error(`NACHA layout ${name} is ${expected - 1} characters, expected ${RECORD_LENGTH}`);
  }
  return layout;
}

/** Record type "1". */
export const FILE_HEADER = defineLayout("FILE_HEADER", {
  recordTypeCode: f(1, 1, "C"), // "1"
  priorityCode: f(2, 2, "N"), // "01"
  immediateDestination: f(4, 10, "C"), // blank + 9-digit routing number of the receiving point
  immediateOrigin: f(14, 10, "C"), // blank + 9-digit routing, or a 10-char company id (often "1" + EIN)
  fileCreationDate: f(24, 6, "N"), // YYMMDD
  fileCreationTime: f(30, 4, "N"), // HHMM
  fileIdModifier: f(34, 1, "A"), // A-Z, 0-9; distinguishes multiple files created the same day
  recordSize: f(35, 3, "N"), // "094"
  blockingFactor: f(38, 2, "N"), // "10"
  formatCode: f(40, 1, "N"), // "1"
  immediateDestinationName: f(41, 23, "A"),
  immediateOriginName: f(64, 23, "A"),
  referenceCode: f(87, 8, "A"),
});

/** Record type "5". */
export const BATCH_HEADER = defineLayout("BATCH_HEADER", {
  recordTypeCode: f(1, 1, "C"), // "5"
  serviceClassCode: f(2, 3, "N"), // 200 mixed, 220 credits only, 225 debits only
  companyName: f(5, 16, "A"),
  companyDiscretionaryData: f(21, 20, "A"),
  companyIdentification: f(41, 10, "A"),
  standardEntryClassCode: f(51, 3, "A"), // PPD, CCD, ...
  companyEntryDescription: f(54, 10, "A"), // shown on the receiver's statement, e.g. "DISTRIB"
  companyDescriptiveDate: f(64, 6, "A"),
  effectiveEntryDate: f(70, 6, "N"), // YYMMDD
  settlementDate: f(76, 3, "C"), // Julian day; inserted by the ACH operator, left blank by originators
  originatorStatusCode: f(79, 1, "A"), // "1" for a depository financial institution
  originatingDfiIdentification: f(80, 8, "N"), // first 8 digits of the ODFI routing number
  batchNumber: f(88, 7, "N"),
});

/** Record type "6" (PPD and CCD share this layout; CCD calls 40-54 "Identification Number" and 55-76 "Receiving Company Name"). */
export const ENTRY_DETAIL = defineLayout("ENTRY_DETAIL", {
  recordTypeCode: f(1, 1, "C"), // "6"
  transactionCode: f(2, 2, "N"),
  receivingDfiIdentification: f(4, 8, "N"), // first 8 digits of RDFI routing; these feed the entry hash
  checkDigit: f(12, 1, "N"), // 9th routing digit
  dfiAccountNumber: f(13, 17, "A"),
  amount: f(30, 10, "N"), // cents, $$$$$$$$¢¢
  individualIdentificationNumber: f(40, 15, "A"),
  individualName: f(55, 22, "A"),
  discretionaryData: f(77, 2, "A"),
  addendaRecordIndicator: f(79, 1, "N"), // "0" none, "1" one or more addenda follow
  traceNumber: f(80, 15, "N"), // ODFI (8) + entry sequence number (7)
});

/** Record type "7", addenda type "05" (the only addenda type allowed for PPD/CCD). */
export const ADDENDA = defineLayout("ADDENDA", {
  recordTypeCode: f(1, 1, "C"), // "7"
  addendaTypeCode: f(2, 2, "N"), // "05"
  paymentRelatedInformation: f(4, 80, "A"),
  addendaSequenceNumber: f(84, 4, "N"),
  entryDetailSequenceNumber: f(88, 7, "N"), // last 7 digits of the parent entry's trace number
});

/** Record type "8". */
export const BATCH_CONTROL = defineLayout("BATCH_CONTROL", {
  recordTypeCode: f(1, 1, "C"), // "8"
  serviceClassCode: f(2, 3, "N"),
  entryAddendaCount: f(5, 6, "N"), // number of 6 + 7 records in the batch
  entryHash: f(11, 10, "N"), // sum of 8-digit RDFI ids, rightmost 10 digits
  totalDebitEntryDollarAmount: f(21, 12, "N"),
  totalCreditEntryDollarAmount: f(33, 12, "N"),
  companyIdentification: f(45, 10, "A"),
  messageAuthenticationCode: f(55, 19, "A"), // blank unless MAC is used
  reserved: f(74, 6, "C"), // blank
  originatingDfiIdentification: f(80, 8, "N"),
  batchNumber: f(88, 7, "N"),
});

/** Record type "9". */
export const FILE_CONTROL = defineLayout("FILE_CONTROL", {
  recordTypeCode: f(1, 1, "C"), // "9"
  batchCount: f(2, 6, "N"),
  blockCount: f(8, 6, "N"), // number of 10-record blocks, including 9-filler records
  entryAddendaCount: f(14, 8, "N"),
  entryHash: f(22, 10, "N"),
  totalDebitEntryDollarAmount: f(32, 12, "N"),
  totalCreditEntryDollarAmount: f(44, 12, "N"),
  reserved: f(56, 39, "C"), // blank
});

/** Filler record used to complete the last block: 94 "9"s. */
export const PADDING_RECORD = "9".repeat(RECORD_LENGTH);

/** Read a field from a record using its 1-based layout position. */
export function readField(line: string, spec: FieldSpec): string {
  return line.slice(spec.start - 1, spec.start - 1 + spec.length);
}

/**
 * Concatenate already-formatted field values into a record. Throws if any
 * value has the wrong width; this is an internal invariant, not input validation.
 */
export function composeRecord<L extends Layout>(
  layout: L,
  values: { readonly [K in keyof L]: string },
): string {
  const keys = (Object.keys(layout) as (keyof L & string)[]).sort(
    (a, b) => layout[a]!.start - layout[b]!.start,
  );
  let record = "";
  for (const key of keys) {
    const value = values[key];
    if (value.length !== layout[key]!.length) {
      throw new Error(
        `internal: field ${key} formatted to ${value.length} chars, expected ${layout[key]!.length}`,
      );
    }
    record += value;
  }
  return record;
}
