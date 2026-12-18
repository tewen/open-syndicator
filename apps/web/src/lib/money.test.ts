// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { centsToDollarString, formatCents, parseDollarsToCents } from "./money";

describe("parseDollarsToCents", () => {
  it.each([
    ["1,234.56", "123456"],
    ["$1000", "100000"],
    ["0.07", "7"],
    [".5", "50"],
    ["10.", "1000"],
    ["000012.30", "1230"],
    ["99999999999999999999.99", "9999999999999999999999"],
    ["", ""],
  ])("%s -> %s", (input, cents) => {
    expect(parseDollarsToCents(input)).toBe(cents);
  });

  it.each(["1.234", "abc", "1.2.3", "-5", "."])("rejects %s", (input) => {
    expect(parseDollarsToCents(input)).toBeNull();
  });

  it("allows negatives when asked", () => {
    expect(parseDollarsToCents("-5.25", { allowNegative: true })).toBe("-525");
  });
});

describe("formatCents", () => {
  it.each([
    ["0", "$0.00"],
    ["7", "$0.07"],
    ["123456", "$1,234.56"],
    ["1000000", "$10,000.00"],
    ["-500", "-$5.00"],
    ["9999999999999999999999", "$99,999,999,999,999,999,999.99"],
  ])("%s -> %s", (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  it("formats without grouping", () => {
    expect(centsToDollarString("123456", { grouping: false })).toBe("1234.56");
  });
});
