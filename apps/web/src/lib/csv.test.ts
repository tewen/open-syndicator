// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { csvHeader, csvRowCount, normalizeHeader } from "./csv";

describe("csvHeader", () => {
  it("reads quoted headers and stops at the first line", () => {
    expect(csvHeader('﻿"First Name","Email, work",Tags\nAda,a@x.io,vip')).toEqual([
      "First Name",
      "Email, work",
      "Tags",
    ]);
  });
  it("handles escaped quotes and CRLF", () => {
    expect(csvHeader('a,"b ""c"""\r\n1,2')).toEqual(["a", 'b "c"']);
  });
  it("returns [] for empty input", () => {
    expect(csvHeader("")).toEqual([]);
  });
});

describe("csvRowCount", () => {
  it("ignores blank lines and quoted newlines", () => {
    expect(csvRowCount('a,b\n1,"x\ny"\n\n2,3\n')).toBe(2);
  });
});

describe("normalizeHeader", () => {
  it("matches the API's normalization", () => {
    expect(normalizeHeader(" First Name ")).toBe("first_name");
    expect(normalizeHeader("E-mail")).toBe("e_mail");
  });
});
