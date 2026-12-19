// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  formatMultiple,
  formatNumber,
  formatPercent,
  fractionToPercentInput,
  percentToFraction,
  roundDecimal,
  shiftDecimal,
} from "./decimal";

describe("decimal strings", () => {
  it("rounds half away from zero", () => {
    expect(roundDecimal("1.3828", 2)).toBe("1.38");
    expect(roundDecimal("1.385", 2)).toBe("1.39");
    expect(roundDecimal("9.995", 2)).toBe("10.00");
    expect(roundDecimal("-0.004", 2)).toBe("0.00");
    expect(roundDecimal("-2.5", 0)).toBe("-3");
    expect(roundDecimal("abc", 2)).toBeNull();
  });

  it("shifts the decimal point", () => {
    expect(shiftDecimal("0.385432", 2)).toBe("38.5432");
    expect(shiftDecimal("8", -2)).toBe("0.08");
    expect(shiftDecimal("12.5", -2)).toBe("0.125");
    expect(shiftDecimal("0.6", 2)).toBe("60");
  });

  it("formats percentages, multiples and numbers", () => {
    expect(formatPercent("0.385432")).toBe("38.54%");
    expect(formatPercent("-0.051")).toBe("-5.10%");
    expect(formatPercent(null)).toBe("—");
    expect(formatPercent("0.60000000", 4)).toBe("60.0000%");
    expect(formatMultiple("1.3828")).toBe("1.38x");
    expect(formatNumber("1234567.891", 2)).toBe("1,234,567.89");
    expect(formatNumber("1000")).toBe("1,000");
  });

  it("converts entered percentages to fractions", () => {
    expect(percentToFraction("8")).toBe("0.08");
    expect(percentToFraction("8.5%")).toBe("0.085");
    expect(percentToFraction("100", { max: 100 })).toBe("1");
    expect(percentToFraction("100.5", { max: 100 })).toBeNull();
    expect(percentToFraction("12.1234567", { maxFractionDp: 8 })).toBeNull();
    expect(percentToFraction("x")).toBeNull();
    expect(fractionToPercentInput("0.08")).toBe("8");
    expect(fractionToPercentInput("0.125")).toBe("12.5");
  });
});
