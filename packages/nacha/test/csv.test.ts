// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  buildPaymentRegisterCsv,
  buildPositivePayCsv,
  CsvExportError,
  escapeCsvCell,
  formatCents,
  guardFormula,
} from "../src/index";

describe("formatCents", () => {
  it.each([
    [0, "0.00"],
    [1, "0.01"],
    [99, "0.99"],
    [100, "1.00"],
    [123456789, "1234567.89"],
    [123456789n, "1234567.89"],
    [-150, "-1.50"],
    [9007199254740993n, "90071992547409.93"],
  ])("%s cents → %s", (cents, dollars) => {
    expect(formatCents(cents)).toBe(dollars);
  });

  it("rejects floats", () => {
    expect(() => formatCents(1.5)).toThrow(CsvExportError);
    expect(() => formatCents(Number.POSITIVE_INFINITY)).toThrow(CsvExportError);
  });
});

describe("CSV escaping", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell("Doe, Jane")).toBe('"Doe, Jane"');
    expect(escapeCsvCell('The "Fake" Trust')).toBe('"The ""Fake"" Trust"');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("line1\r\nline2")).toBe('"line1\r\nline2"');
  });

  it("guards formula injection", () => {
    expect(guardFormula('=HYPERLINK("http://example.invalid")')).toBe(
      '\'=HYPERLINK("http://example.invalid")',
    );
    expect(guardFormula("+1")).toBe("'+1");
    expect(guardFormula("-1")).toBe("'-1");
    expect(guardFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(guardFormula("\tcmd")).toBe("'\tcmd");
    expect(guardFormula("\rcmd")).toBe("'\rcmd");
    expect(guardFormula("Safe = name")).toBe("Safe = name");
    expect(guardFormula("")).toBe("");
    // guard applies before quoting
    expect(escapeCsvCell('=1+2,"x"')).toBe('"\'=1+2,""x"""');
    expect(escapeCsvCell("\rcmd")).toBe('"\'\rcmd"');
  });
});

describe("buildPositivePayCsv", () => {
  it("builds rows with header, dollars, and void flag", () => {
    const csv = buildPositivePayCsv([
      {
        accountNumber: "4321",
        checkNumber: "1001",
        issueDate: "2026-12-15",
        amountCents: 150000,
        payeeName: "Test Investor One",
      },
      {
        accountNumber: "4321",
        checkNumber: "1002",
        issueDate: "2026-12-15",
        amountCents: 99,
        payeeName: "=cmd|' /C calc'!A0",
        void: true,
      },
      {
        accountNumber: "4321",
        checkNumber: "1003",
        issueDate: "2026-12-16",
        amountCents: 1n,
        payeeName: 'Doe, "Fake" Jane',
      },
    ]);
    expect(csv).toBe(
      [
        "account_number,check_number,issue_date,amount,payee_name,void",
        "4321,1001,2026-12-15,1500.00,Test Investor One,N",
        "4321,1002,2026-12-15,0.99,'=cmd|' /C calc'!A0,Y",
        '4321,1003,2026-12-16,0.01,"Doe, ""Fake"" Jane",N',
        "",
      ].join("\r\n"),
    );
  });

  it("supports LF and no header", () => {
    const csv = buildPositivePayCsv(
      [
        {
          accountNumber: "4321",
          checkNumber: "7",
          issueDate: "2026-01-02",
          amountCents: 100,
          payeeName: "Sample Payee",
        },
      ],
      { lineSeparator: "\n", includeHeader: false },
    );
    expect(csv).toBe("4321,7,2026-01-02,1.00,Sample Payee,N\n");
  });

  it("rejects bad dates and amounts", () => {
    const base = {
      accountNumber: "4321",
      checkNumber: "7",
      issueDate: "2026-01-02",
      amountCents: 100,
      payeeName: "X",
    };
    expect(() => buildPositivePayCsv([{ ...base, issueDate: "01/02/2026" }])).toThrow(/issueDate/);
    expect(() => buildPositivePayCsv([{ ...base, amountCents: 1.25 }])).toThrow(CsvExportError);
    expect(() => buildPositivePayCsv([{ ...base, amountCents: -5 }])).toThrow(/negative/);
  });
});

describe("buildPaymentRegisterCsv", () => {
  it("builds rows with escaping and empty provider refs", () => {
    const csv = buildPaymentRegisterCsv(
      [
        {
          id: "pay_1",
          payeeName: "Test Investor One",
          method: "ach",
          amountCents: 250050,
          status: "success",
          providerRef: "tr_123",
          date: "2026-12-15",
        },
        {
          id: "pay_2",
          payeeName: "@Fake Holdings, LLC",
          method: "check",
          amountCents: 100,
          status: "mailed",
          providerRef: null,
          date: "2026-12-15",
        },
        {
          id: "pay_3",
          payeeName: "Sample Trust",
          method: "wire",
          amountCents: 123456789,
          status: "pending",
          date: "2026-12-16",
        },
      ],
      { lineSeparator: "\n" },
    );
    expect(csv).toBe(
      [
        "id,payee_name,method,amount,status,provider_ref,date",
        "pay_1,Test Investor One,ach,2500.50,success,tr_123,2026-12-15",
        'pay_2,"\'@Fake Holdings, LLC",check,1.00,mailed,,2026-12-15',
        "pay_3,Sample Trust,wire,1234567.89,pending,,2026-12-16",
        "",
      ].join("\n"),
    );
  });

  it("rejects unknown methods and statuses", () => {
    const base = {
      id: "p",
      payeeName: "X",
      method: "ach",
      amountCents: 1,
      status: "pending",
      date: "2026-12-15",
    } as const;
    expect(() => buildPaymentRegisterCsv([{ ...base, method: "crypto" as never }])).toThrow(/method/);
    expect(() => buildPaymentRegisterCsv([{ ...base, status: "done" as never }])).toThrow(/status/);
  });
});
