// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  buildNachaFile,
  computeEntryHash,
  isValidRoutingNumber,
  NachaError,
  routingCheckDigit,
  validateNachaFile,
  type BatchInput,
  type EntryInput,
  type NachaFileInput,
} from "../src/index";

// All names, ids and account numbers below are fake. Routing numbers
// 111111118 / 222222226 / 333333334 are synthetic numbers with a valid ABA
// check digit; 021000021 is the canonical textbook example.
const HEADER: NachaFileInput["header"] = {
  immediateDestination: "021000021",
  immediateOrigin: "1234567890",
  immediateDestinationName: "Fake Bank NA",
  immediateOriginName: "Acme Fake Fund LLC",
  fileCreationDate: "2026-12-11",
  fileCreationTime: "09:30",
  fileIdModifier: "A",
  referenceCode: "DIST0001",
};

const ENTRIES: EntryInput[] = [
  {
    transactionCode: 22,
    receivingDfiRouting: "111111118",
    dfiAccountNumber: "12345678901",
    amountCents: 150000,
    individualId: "INV-0001",
    receiverName: "Test Investor One",
  },
  {
    transactionCode: 32,
    receivingDfiRouting: "222222226",
    dfiAccountNumber: "98765",
    amountCents: 250050n,
    individualId: "INV-0002",
    receiverName: "Test Investor Two",
  },
  {
    transactionCode: 22,
    receivingDfiRouting: "333333334",
    dfiAccountNumber: "555",
    amountCents: 99,
    individualId: "INV-0003",
    receiverName: "Sample Payee Three",
  },
];

const PPD_BATCH: BatchInput = {
  serviceClassCode: 220,
  secCode: "PPD",
  companyName: "Acme Fake Fund",
  companyIdentification: "1234567890",
  companyEntryDescription: "DISTRIB",
  effectiveEntryDate: "2026-12-15",
  originatingDfiId: "02100002",
  batchNumber: 1,
  entries: ENTRIES,
};

const sp = (n: number) => " ".repeat(n);

function lines(file: string, sep = "\n"): string[] {
  const parts = file.split(sep);
  expect(parts.pop()).toBe(""); // trailing separator
  return parts;
}

describe("buildNachaFile: known-good 1-batch PPD credit file", () => {
  const file = buildNachaFile({ header: HEADER, batches: [PPD_BATCH] });
  const recs = lines(file);

  it("has 7 data records padded to 10, every record 94 chars", () => {
    expect(recs).toHaveLength(10);
    for (const r of recs) expect(r).toHaveLength(94);
    expect(recs.map((r) => r[0]).join("")).toBe("1566689999");
  });

  it("file header matches field by field", () => {
    expect(recs[0]).toBe(
      "1" + // record type
        "01" + // priority
        " 021000021" + // immediate destination (blank + routing)
        "1234567890" + // immediate origin
        "261211" + // creation date YYMMDD
        "0930" + // creation time
        "A" + // file id modifier
        "094" + // record size
        "10" + // blocking factor
        "1" + // format code
        "FAKE BANK NA" +
        sp(11) + // destination name (23)
        "ACME FAKE FUND LLC" +
        sp(5) + // origin name (23)
        "DIST0001", // reference code
    );
  });

  it("batch header matches field by field", () => {
    expect(recs[1]).toBe(
      "5" +
        "220" +
        "ACME FAKE FUND" +
        sp(2) + // company name (16)
        sp(20) + // discretionary data
        "1234567890" + // company id
        "PPD" +
        "DISTRIB" +
        sp(3) + // entry description (10)
        sp(6) + // descriptive date
        "261215" + // effective entry date
        sp(3) + // settlement date (blank)
        "1" + // originator status
        "02100002" + // ODFI
        "0000001", // batch number
    );
  });

  it("entry detail records match field by field", () => {
    expect(recs[2]).toBe(
      "6" +
        "22" +
        "11111111" +
        "8" +
        "12345678901" +
        sp(6) +
        "0000150000" +
        "INV-0001" +
        sp(7) +
        "TEST INVESTOR ONE" +
        sp(5) +
        sp(2) +
        "0" +
        "021000020000001",
    );
    expect(recs[3]).toBe(
      "6" +
        "32" +
        "22222222" +
        "6" +
        "98765" +
        sp(12) +
        "0000250050" +
        "INV-0002" +
        sp(7) +
        "TEST INVESTOR TWO" +
        sp(5) +
        sp(2) +
        "0" +
        "021000020000002",
    );
    expect(recs[4]).toBe(
      "6" +
        "22" +
        "33333333" +
        "4" +
        "555" +
        sp(14) +
        "0000000099" +
        "INV-0003" +
        sp(7) +
        "SAMPLE PAYEE THREE" +
        sp(4) +
        sp(2) +
        "0" +
        "021000020000003",
    );
  });

  it("batch control: count 3, hash 11111111+22222222+33333333, credit 1500.00+2500.50+0.99", () => {
    expect(recs[5]).toBe(
      "8" +
        "220" +
        "000003" + // entry/addenda count
        "0066666666" + // entry hash
        "000000000000" + // total debit
        "000000400149" + // total credit = 150000 + 250050 + 99
        "1234567890" + // company id
        sp(19) + // MAC
        sp(6) + // reserved
        "02100002" +
        "0000001",
    );
  });

  it("file control: 1 batch, 1 block, 3 entries, same hash and totals", () => {
    expect(recs[6]).toBe(
      "9" + "000001" + "000001" + "00000003" + "0066666666" + "000000000000" + "000000400149" + sp(39),
    );
  });

  it("pads with 9-filled records", () => {
    for (const r of recs.slice(7)) expect(r).toBe("9".repeat(94));
  });

  it("validates", () => {
    expect(validateNachaFile(file)).toEqual({ ok: true, errors: [] });
  });

  it("is deterministic", () => {
    expect(buildNachaFile({ header: HEADER, batches: [PPD_BATCH] })).toBe(file);
  });
});

describe("buildNachaFile: options and edge layouts", () => {
  it("supports CRLF separators", () => {
    const file = buildNachaFile({ header: HEADER, batches: [PPD_BATCH] }, { lineSeparator: "\r\n" });
    const recs = lines(file, "\r\n");
    expect(recs).toHaveLength(10);
    expect(file.replaceAll("\r\n", "")).not.toContain("\n");
    expect(validateNachaFile(file).ok).toBe(true);
  });

  it("omits the trailing separator when asked", () => {
    const file = buildNachaFile({ header: HEADER, batches: [PPD_BATCH] }, { trailingNewline: false });
    expect(file.endsWith("9".repeat(94))).toBe(true);
    expect(validateNachaFile(file).ok).toBe(true);
  });

  it("adds no padding when records already fill a block exactly", () => {
    // 1 header + 1 batch header + 6 entries + 1 batch control + 1 file control = 10
    const entries = Array.from({ length: 6 }, (_, i) => ({ ...ENTRIES[0]!, individualId: `INV-${i}` }));
    const file = buildNachaFile({ header: HEADER, batches: [{ ...PPD_BATCH, entries }] });
    const recs = lines(file);
    expect(recs).toHaveLength(10);
    expect(recs[9]![0]).toBe("9");
    expect(recs[9]).not.toBe("9".repeat(94));
    expect(recs[9]!.slice(7, 13)).toBe("000001"); // block count
    expect(validateNachaFile(file).ok).toBe(true);
  });

  it("truncates long receiver names to 22 chars", () => {
    const file = buildNachaFile({
      header: HEADER,
      batches: [
        {
          ...PPD_BATCH,
          entries: [{ ...ENTRIES[0]!, receiverName: "Fictional Investor With A Very Long Name" }],
        },
      ],
    });
    expect(lines(file)[2]!.slice(54, 76)).toBe("FICTIONAL INVESTOR WIT");
  });

  it("accepts a 9-digit immediate origin and emits it with a leading blank", () => {
    const file = buildNachaFile({
      header: { ...HEADER, immediateOrigin: "111111118" },
      batches: [PPD_BATCH],
    });
    expect(lines(file)[0]!.slice(13, 23)).toBe(" 111111118");
  });
});

describe("buildNachaFile: multi-batch", () => {
  const ccdBatch: BatchInput = {
    serviceClassCode: 200,
    secCode: "CCD",
    companyName: "Acme Fake Fund",
    companyIdentification: "1234567890",
    companyEntryDescription: "DISTRIB",
    effectiveEntryDate: "2026-12-16",
    originatingDfiId: "02100002",
    entries: [
      {
        transactionCode: 22,
        receivingDfiRouting: "011000015",
        dfiAccountNumber: "000111222333",
        amountCents: 1_000_000,
        individualId: "LLC-0001",
        receiverName: "Example Holdings LLC",
        addendaInfo: "Q4 2026 distribution - Fake Fund I",
      },
      {
        transactionCode: 27,
        receivingDfiRouting: "111111118",
        dfiAccountNumber: "444",
        amountCents: 2500,
        individualId: "LLC-0002",
        receiverName: "Sample Trust",
      },
    ],
  };

  const file = buildNachaFile({ header: HEADER, batches: [PPD_BATCH, ccdBatch] });
  const recs = lines(file);

  it("lays out records and pads to 2 blocks", () => {
    // 1 + (1+3+1) + (1+2 entries+1 addenda+1) + 1 = 12 → 20
    expect(recs.map((r) => r[0]).join("")).toBe("156668567689" + "9".repeat(8));
    expect(recs).toHaveLength(20);
    for (const r of recs) expect(r).toHaveLength(94);
  });

  it("defaults the second batch number to 2 and continues trace sequences", () => {
    expect(recs[6]!.slice(87)).toBe("0000002");
    expect(recs[7]!.slice(79)).toBe("021000020000004");
    expect(recs[7]![78]).toBe("1"); // addenda indicator
    expect(recs[8]).toBe("7" + "05" + "Q4 2026 DISTRIBUTION - FAKE FUND I".padEnd(80) + "0001" + "0000004");
    expect(recs[9]!.slice(79)).toBe("021000020000005");
  });

  it("second batch control counts the addenda and splits debits/credits", () => {
    const bc = recs[10]!;
    expect(bc.slice(0, 4)).toBe("8200");
    expect(bc.slice(4, 10)).toBe("000003"); // 2 entries + 1 addenda
    expect(bc.slice(10, 20)).toBe(String(1100001 + 11111111).padStart(10, "0"));
    expect(bc.slice(20, 32)).toBe("000000002500");
    expect(bc.slice(32, 44)).toBe("000001000000");
  });

  it("file control aggregates both batches", () => {
    const fc = recs[11]!;
    expect(fc.slice(0, 7)).toBe("9000002"); // batch count
    expect(fc.slice(7, 13)).toBe("000002"); // block count
    expect(fc.slice(13, 21)).toBe("00000006");
    expect(fc.slice(21, 31)).toBe(String(66666666 + 1100001 + 11111111).padStart(10, "0"));
    expect(fc.slice(31, 43)).toBe("000000002500");
    expect(fc.slice(43, 55)).toBe("000001400149");
  });

  it("validates", () => {
    expect(validateNachaFile(file)).toEqual({ ok: true, errors: [] });
  });
});

describe("buildNachaFile: input rejection", () => {
  const withEntry = (patch: Partial<EntryInput>, batchPatch: Partial<BatchInput> = {}): NachaFileInput => ({
    header: HEADER,
    batches: [{ ...PPD_BATCH, ...batchPatch, entries: [{ ...ENTRIES[0]!, ...patch }] }],
  });
  const codeOf = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(NachaError);
      return (e as NachaError).code;
    }
    return undefined;
  };

  it("rejects bad routing check digits", () => {
    expect(codeOf(() => buildNachaFile(withEntry({ receivingDfiRouting: "021000022" })))).toBe(
      "INVALID_ROUTING_NUMBER",
    );
    expect(codeOf(() => buildNachaFile(withEntry({ receivingDfiRouting: "12345" })))).toBe(
      "INVALID_ROUTING_NUMBER",
    );
    expect(
      codeOf(() =>
        buildNachaFile({ header: { ...HEADER, immediateDestination: "021000022" }, batches: [PPD_BATCH] }),
      ),
    ).toBe("INVALID_ROUTING_NUMBER");
  });

  it("rejects non-integer, negative and oversized amounts", () => {
    expect(codeOf(() => buildNachaFile(withEntry({ amountCents: 10.5 })))).toBe("INVALID_AMOUNT");
    expect(codeOf(() => buildNachaFile(withEntry({ amountCents: Number.NaN })))).toBe("INVALID_AMOUNT");
    expect(codeOf(() => buildNachaFile(withEntry({ amountCents: -1 })))).toBe("INVALID_AMOUNT");
    expect(codeOf(() => buildNachaFile(withEntry({ amountCents: -1n })))).toBe("INVALID_AMOUNT");
    expect(codeOf(() => buildNachaFile(withEntry({ amountCents: 10_000_000_000 })))).toBe("AMOUNT_TOO_LARGE");
    // max 10-digit amount is fine
    expect(validateNachaFile(buildNachaFile(withEntry({ amountCents: 9_999_999_999 }))).ok).toBe(true);
  });

  it("rejects account numbers over 17 chars without echoing them", () => {
    const secret = "998877665544332211";
    try {
      buildNachaFile(withEntry({ dfiAccountNumber: secret }));
      expect.unreachable();
    } catch (e) {
      expect((e as NachaError).code).toBe("FIELD_TOO_LONG");
      expect((e as NachaError).field).toBe("batches[0].entries[0].dfiAccountNumber");
      expect((e as Error).message).not.toContain(secret);
    }
  });

  it("does not echo account numbers on invalid characters", () => {
    try {
      buildNachaFile(withEntry({ dfiAccountNumber: "12345é" }));
      expect.unreachable();
    } catch (e) {
      expect((e as NachaError).code).toBe("INVALID_CHARACTER");
      expect((e as Error).message).not.toContain("12345");
    }
  });

  it("rejects characters outside the NACHA set", () => {
    expect(codeOf(() => buildNachaFile(withEntry({ receiverName: "José Fakeperson" })))).toBe(
      "INVALID_CHARACTER",
    );
    expect(codeOf(() => buildNachaFile(withEntry({ receiverName: "Line\nBreak" })))).toBe(
      "INVALID_CHARACTER",
    );
  });

  it("rejects over-long company fields", () => {
    expect(codeOf(() => buildNachaFile(withEntry({}, { companyEntryDescription: "DISTRIBUTION" })))).toBe(
      "FIELD_TOO_LONG",
    );
  });

  it("rejects debit entries in a 220 batch and nonzero prenotes", () => {
    expect(codeOf(() => buildNachaFile(withEntry({ transactionCode: 27 })))).toBe("INVALID_INPUT");
    expect(codeOf(() => buildNachaFile(withEntry({ transactionCode: 23 })))).toBe("INVALID_AMOUNT");
    expect(validateNachaFile(buildNachaFile(withEntry({ transactionCode: 23, amountCents: 0 }))).ok).toBe(
      true,
    );
  });

  it("rejects empty files/batches and bad ODFI ids", () => {
    expect(codeOf(() => buildNachaFile({ header: HEADER, batches: [] }))).toBe("INVALID_INPUT");
    expect(codeOf(() => buildNachaFile({ header: HEADER, batches: [{ ...PPD_BATCH, entries: [] }] }))).toBe(
      "INVALID_INPUT",
    );
    expect(codeOf(() => buildNachaFile(withEntry({}, { originatingDfiId: "021000021" })))).toBe(
      "INVALID_INPUT",
    );
  });

  it("rejects invalid dates", () => {
    expect(codeOf(() => buildNachaFile(withEntry({}, { effectiveEntryDate: "2026-02-30" })))).toBe(
      "INVALID_DATE",
    );
    expect(
      codeOf(() => buildNachaFile({ header: { ...HEADER, fileCreationTime: "2460" }, batches: [PPD_BATCH] })),
    ).toBe("INVALID_DATE");
  });
});

describe("validateNachaFile catches tampering", () => {
  const good = buildNachaFile({ header: HEADER, batches: [PPD_BATCH] });
  const recs = lines(good);
  const rebuild = (r: string[]) => r.join("\n") + "\n";
  const replaceAt = (line: string, start: number, value: string) =>
    line.slice(0, start - 1) + value + line.slice(start - 1 + value.length);

  it("tampered entry amount", () => {
    const r = [...recs];
    r[3] = replaceAt(r[3]!, 30, "0000250051");
    const result = validateNachaFile(rebuild(r));
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(
      /line 6: batch control total credit amount is 400149, expected 400150/,
    );
    expect(result.errors.join("\n")).toMatch(/file control total credit amount/);
  });

  it("wrong record length", () => {
    const r = [...recs];
    r[2] = r[2]!.slice(0, 93);
    const result = validateNachaFile(rebuild(r));
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("line 3: record is 93 characters, expected 94");
  });

  it("wrong entry hash in batch control", () => {
    const r = [...recs];
    r[5] = replaceAt(r[5]!, 11, "0066666667");
    const result = validateNachaFile(rebuild(r));
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("line 6: batch control entry hash is 66666667, expected 66666666");
  });

  it("wrong entry hash in file control", () => {
    const r = [...recs];
    r[6] = replaceAt(r[6]!, 22, "0000000001");
    expect(validateNachaFile(rebuild(r)).errors).toContain(
      "line 7: file control entry hash is 1, expected 66666666",
    );
  });

  it("missing padding", () => {
    const result = validateNachaFile(rebuild(recs.slice(0, 8)));
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(/not a multiple of the blocking factor/);
  });

  it("wrong block count", () => {
    const r = [...recs];
    r[6] = replaceAt(r[6]!, 8, "000002");
    expect(validateNachaFile(rebuild(r)).errors).toContain(
      "line 7: file control block count is 2, expected 1",
    );
  });

  it("records out of order", () => {
    const r = [...recs];
    [r[1], r[2]] = [r[2]!, r[1]!];
    const result = validateNachaFile(rebuild(r));
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(/entry detail record outside a batch/);
  });

  it("missing batch control", () => {
    const r = [...recs];
    r.splice(5, 1);
    r.push("9".repeat(94));
    const result = validateNachaFile(rebuild(r));
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(/missing its batch control record/);
  });

  it("entry count mismatch (deleted entry)", () => {
    const r = [...recs];
    r.splice(4, 1);
    r.push("9".repeat(94));
    const errors = validateNachaFile(rebuild(r)).errors.join("\n");
    expect(errors).toMatch(/batch control entry\/addenda count is 3, expected 2/);
  });

  it("bad RDFI check digit in an entry", () => {
    const r = [...recs];
    r[2] = replaceAt(r[2]!, 12, "9");
    const errors = validateNachaFile(rebuild(r)).errors.join("\n");
    expect(errors).toMatch(/line 3: receiving DFI routing number fails the ABA check digit/);
  });

  it("empty and garbage input do not throw", () => {
    expect(validateNachaFile("").ok).toBe(false);
    expect(validateNachaFile("hello\nworld\n").ok).toBe(false);
  });
});

describe("routing numbers and entry hash", () => {
  it("validates the ABA 3-7-1 check digit", () => {
    expect(isValidRoutingNumber("021000021")).toBe(true);
    expect(isValidRoutingNumber("021000022")).toBe(false);
    expect(isValidRoutingNumber("011000015")).toBe(true);
    expect(isValidRoutingNumber("111111118")).toBe(true);
    expect(isValidRoutingNumber("111111111")).toBe(false);
    expect(isValidRoutingNumber("02100002")).toBe(false);
    expect(isValidRoutingNumber("02100002a")).toBe(false);
    expect(isValidRoutingNumber(" 21000021")).toBe(false);
  });

  it("computes check digits", () => {
    expect(routingCheckDigit("02100002")).toBe("1");
    expect(routingCheckDigit("22222222")).toBe("6");
    expect(routingCheckDigit("33333333")).toBe("4");
  });

  it("keeps only the rightmost 10 digits of the entry hash", () => {
    // 200 * 99999999 = 19,999,999,800 → rightmost 10 digits 9,999,999,800
    expect(computeEntryHash(Array(200).fill("99999999"))).toBe(9_999_999_800n);
  });
});
