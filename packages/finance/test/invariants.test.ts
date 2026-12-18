// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { D, addMonths, allocateProRata, formatCents, parseDollars, runWaterfall, yearFraction } from "../src";

// Small deterministic PRNG so failures are reproducible.
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe("allocation invariants", () => {
  it("largest-remainder allocations always sum exactly to the total", () => {
    const r = rng(42);
    for (let n = 0; n < 500; n++) {
      const total = BigInt(Math.floor(r() * 1e9));
      const weights = Array.from(
        { length: 1 + Math.floor(r() * 30) },
        () => new D(Math.floor(r() * 1e7) + 1),
      );
      const parts = allocateProRata(total, weights);
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(total);
      expect(parts.every((p) => p >= 0n)).toBe(true);
    }
  });

  it("waterfall line items always sum to the distribution total", () => {
    const r = rng(7);
    for (let n = 0; n < 100; n++) {
      const positions = Array.from({ length: 1 + Math.floor(r() * 12) }, (_, i) => ({
        id: `p${String(i).padStart(3, "0")}`,
        classId: r() < 0.5 ? "A" : "B",
        effectiveDate: `2025-0${1 + Math.floor(r() * 9)}-15`,
        ledger: [
          { date: "2025-01-15", kind: "contribution" as const, amount: BigInt(1 + Math.floor(r() * 1e8)) },
        ],
      }));
      const amount = BigInt(Math.floor(r() * 1e10));
      const res = runWaterfall({
        positions,
        date: "2026-06-30",
        amount,
        tiers: [
          { id: "roc", type: "return_of_capital", classes: ["A", "B"] },
          {
            id: "pref",
            type: "preferred_return",
            classes: ["A", "B"],
            rate: "0.07",
            allocationMode: "individual",
          },
          { id: "cu", type: "catch_up", classes: ["A", "B"], targetGpShare: "0.2" },
          { id: "irr", type: "irr_hurdle", classes: ["A", "B"], rate: "0.12", gpShare: "0.2" },
          { id: "split", type: "split", classes: ["A", "B"], gpShare: "0.3" },
        ],
      });
      const s = res.lines.reduce((a, l) => a + l.cents, 0n) + res.unallocatedCents;
      expect(s).toBe(amount);
      expect(res.unallocatedCents).toBe(0n);
    }
  });
});

describe("dates and money formatting", () => {
  it("day counts", () => {
    expect(yearFraction("2025-01-01", "2026-01-01", "act360").toFixed(6)).toBe("1.013889");
    expect(yearFraction("2025-01-31", "2025-03-31", "30_360").times(360).toFixed(6)).toBe("60.000000");
    expect(yearFraction("2027-07-01", "2028-07-01", "actact").toFixed(6)).toBe(
      new D(184).div(365).plus(new D(182).div(366)).toFixed(6),
    );
  });
  it("addMonths clamps to month end", () => {
    expect(addMonths("2025-01-31", 1)).toBe("2025-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2025-11-15", 3)).toBe("2026-02-15");
  });
  it("cents formatting without floats", () => {
    expect(formatCents(1n)).toBe("0.01");
    expect(formatCents(-12345n)).toBe("-123.45");
    expect(parseDollars("$1,234.5")).toBe(123450n);
    expect(() => parseDollars("1.234")).toThrow();
  });
});
