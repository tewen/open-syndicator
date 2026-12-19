// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { type PrefTerms, accruePref, runWaterfall } from "../src";

const contrib = (date: string, dollars: number) => ({
  date,
  kind: "contribution" as const,
  amount: BigInt(dollars * 100),
});

describe("pref compounding anchor", () => {
  const base: PrefTerms = { rate: "0.08", compounding: "quarterly", dayCount: "act365" };

  it("calendar quarterly compounds on Apr 1 and Jul 1 for a mid-quarter contribution", () => {
    // 2025-02-15 → 2025-04-01 is 45 days; 2025-04-01 → 2025-07-01 is 91 days on the compounded base.
    const s = accruePref(
      [contrib("2025-02-15", 100_000)],
      { ...base, compoundingAnchor: "calendar" },
      "2025-07-01",
    );
    expect(s.unpaidPref.toFixed(4)).toBe("300049.3901");
  });

  it("anniversary quarterly (the default) compounds on May 15 instead", () => {
    // 2025-02-15 → 2025-05-15 is 89 days; then 47 days to 2025-07-01 on the compounded base.
    const s = accruePref([contrib("2025-02-15", 100_000)], base, "2025-07-01");
    expect(s.unpaidPref.toFixed(4)).toBe("300091.6645");
    const explicit = accruePref(
      [contrib("2025-02-15", 100_000)],
      { ...base, compoundingAnchor: "anniversary" },
      "2025-07-01",
    );
    expect(explicit.unpaidPref.toString()).toBe(s.unpaidPref.toString());
  });

  it("both anchors agree when the accrual starts on a calendar period boundary (W2)", () => {
    const annual: PrefTerms = { rate: "0.08", compounding: "annual", dayCount: "act365" };
    const cal = accruePref(
      [contrib("2025-01-01", 100_000)],
      { ...annual, compoundingAnchor: "calendar" },
      "2027-01-01",
    );
    expect(cal.unpaidPref.toString()).toBe("1664000");
  });

  it("calendar monthly compounds on the 1st of each month", () => {
    const monthly: PrefTerms = {
      rate: "0.12",
      compounding: "monthly",
      dayCount: "30_360",
      compoundingAnchor: "calendar",
    };
    // 30/360: Jan 1 → Feb 1 → Mar 1 is two 30-day months at 1% each, compounded once on Feb 1.
    const s = accruePref([contrib("2025-01-01", 100_000)], monthly, "2025-03-01");
    expect(s.unpaidPref.toString()).toBe("201000");
  });

  it("the waterfall passes the anchor through to preferred return tiers", () => {
    const run = (anchor: "calendar" | "anniversary") =>
      runWaterfall({
        date: "2025-07-01",
        amount: 1_000_000n,
        positions: [
          {
            id: "p1",
            classId: "A",
            effectiveDate: "2025-02-15",
            units: "1",
            ledger: [{ date: "2025-02-15", kind: "contribution", amount: 10_000_000n }],
          },
        ],
        tiers: [
          {
            id: "pref",
            type: "preferred_return",
            classes: ["A"],
            rate: "0.08",
            compounding: "quarterly",
            compoundingAnchor: anchor,
          },
        ],
      });
    const pref = (anchor: "calendar" | "anniversary") =>
      run(anchor)
        .lines.filter((l) => l.kind === "pref_paid")
        .reduce((a, l) => a + l.cents, 0n);
    expect(pref("calendar")).toBe(300049n);
    expect(pref("anniversary")).toBe(300092n);
  });
});
