// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worked examples from the project spec §5, as executable tests (DIST-01 AC, epics E1.2/E1.5/E1.6).
 */
import { describe, expect, it } from "vitest";
import {
  D,
  accruePref,
  allocateCapitalCall,
  allocateProRata,
  computeOwnership,
  displayPct,
  performance,
  runWaterfall,
  storePct,
  xirr,
  type WaterfallPosition,
  type WaterfallTier,
} from "../src";

const $ = (dollars: number) => BigInt(Math.round(dollars * 100));

describe("5.1 Preferred return", () => {
  it("W1: $100k at 8% simple Act/365 for 365 days accrues $8,000; paying $5,000 leaves $3,000", () => {
    const terms = { rate: "0.08", compounding: "none" as const, dayCount: "act365" as const };
    const contrib = { date: "2025-01-01", kind: "contribution" as const, amount: $(100_000) };
    const s = accruePref([contrib], terms, "2026-01-01");
    expect(s.unpaidPref.toFixed(2)).toBe($(8_000).toString() + ".00");

    const after = accruePref(
      [contrib, { date: "2026-01-01", kind: "pref_paid", amount: $(5_000) }],
      terms,
      "2026-01-01",
    );
    expect(after.unpaidPref.toString()).toBe($(3_000).toString());
  });

  it("W2: two years simple = $16,000; annual compounding = $16,640", () => {
    const contrib = { date: "2025-01-01", kind: "contribution" as const, amount: $(100_000) };
    const simple = accruePref(
      [contrib],
      { rate: "0.08", compounding: "none", dayCount: "act365" },
      "2027-01-01",
    );
    expect(simple.unpaidPref.toString()).toBe($(16_000).toString());
    const compound = accruePref(
      [contrib],
      { rate: "0.08", compounding: "annual", dayCount: "act365" },
      "2027-01-01",
    );
    expect(compound.unpaidPref.toString()).toBe($(16_640).toString());
  });
});

const lp = (
  id: string,
  classId: string,
  amount: number,
  effectiveDate = "2025-01-01",
): WaterfallPosition => ({
  id,
  classId,
  effectiveDate,
  ledger: [{ date: effectiveDate, kind: "contribution", amount: $(amount) }],
});

describe("5.1 Waterfall", () => {
  it("W3: ROC → 8% pref → 100% GP catch-up to 20% → 80/20 split", () => {
    const tiers: WaterfallTier[] = [
      { id: "roc", type: "return_of_capital", classes: ["A"] },
      { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.08" },
      { id: "catchup", type: "catch_up", classes: ["A"], gpShare: "1", targetGpShare: "0.20" },
      { id: "split", type: "split", classes: ["A"], gpShare: "0.20" },
    ];
    const r = runWaterfall({
      tiers,
      positions: [lp("lp1", "A", 1_000_000)],
      date: "2026-01-01",
      amount: $(1_500_000),
    });
    expect(r.byTier.get("roc")).toEqual({ lp: $(1_000_000), gp: 0n });
    expect(r.byTier.get("pref")).toEqual({ lp: $(80_000), gp: 0n });
    expect(r.byTier.get("catchup")).toEqual({ lp: 0n, gp: $(20_000) });
    expect(r.byTier.get("split")).toEqual({ lp: $(320_000), gp: $(80_000) });
    expect(r.byParticipant.get("lp1")).toBe($(1_400_000));
    expect(r.byParticipant.get("gp")).toBe($(100_000));
    expect(r.unallocatedCents).toBe(0n);
    // GP share of profit = 100,000 / 500,000 = 20%
  });

  it("W4: multi-tier IRR promote without catch-up", () => {
    const tiers: WaterfallTier[] = [
      { id: "roc", type: "return_of_capital", classes: ["A"] },
      { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.08" },
      { id: "irr15", type: "irr_hurdle", classes: ["A"], rate: "0.15", gpShare: "0.20" },
      { id: "after", type: "split", classes: ["A"], gpShare: "0.30" },
    ];
    const r = runWaterfall({
      tiers,
      positions: [lp("lp1", "A", 1_000_000)],
      date: "2026-01-01",
      amount: $(1_500_000),
    });
    expect(r.byTier.get("irr15")).toEqual({ lp: $(70_000), gp: $(17_500) });
    expect(r.byTier.get("after")).toEqual({ lp: $(232_750), gp: $(99_750) });
    expect(r.byParticipant.get("lp1")).toBe($(1_382_750));
    expect(r.byParticipant.get("gp")).toBe($(117_250));
  });

  it("W5: pro rata within class — Alice $600k / Bob $400k share the LP total of $1,382,750", () => {
    const tiers: WaterfallTier[] = [
      { id: "roc", type: "return_of_capital", classes: ["A"] },
      { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.08" },
      { id: "irr15", type: "irr_hurdle", classes: ["A"], rate: "0.15", gpShare: "0.20" },
      { id: "after", type: "split", classes: ["A"], gpShare: "0.30" },
    ];
    const r = runWaterfall({
      tiers,
      positions: [lp("alice", "A", 600_000), lp("bob", "A", 400_000)],
      date: "2026-01-01",
      amount: $(1_500_000),
    });
    expect(r.byParticipant.get("alice")).toBe($(829_650));
    expect(r.byParticipant.get("bob")).toBe($(553_100));
    expect(r.byParticipant.get("gp")).toBe($(117_250));
  });

  it("individual mode gives the same answer as pro rata when investors are identical in timing", () => {
    const tiers: WaterfallTier[] = [
      { id: "roc", type: "return_of_capital", classes: ["A"], allocationMode: "individual" },
      { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.08", allocationMode: "individual" },
      { id: "split", type: "split", classes: ["A"], gpShare: "0.20" },
    ];
    const r = runWaterfall({
      tiers,
      positions: [lp("alice", "A", 600_000), lp("bob", "A", 400_000)],
      date: "2026-01-01",
      amount: $(1_100_000),
    });
    expect(r.byTier.get("pref")!.lp).toBe($(80_000));
    expect(r.byParticipant.get("alice")! + r.byParticipant.get("bob")! + r.byParticipant.get("gp")!).toBe(
      $(1_100_000),
    );
  });

  it("individual mode: a later investor accrues less pref", () => {
    const tiers: WaterfallTier[] = [
      { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.10", allocationMode: "individual" },
      { id: "rest", type: "pro_rata", classes: ["A"] },
    ];
    const r = runWaterfall({
      tiers,
      positions: [lp("early", "A", 100_000, "2025-01-01"), lp("late", "A", 100_000, "2025-07-02")],
      date: "2026-01-01",
      // only pref; early accrued 10,000.00; late accrued 100,000 × 0.10 × 183/365
      amount: "clear_hurdles",
    });
    const late = new D(100_000_00).times("0.10").times(183).dividedBy(365);
    expect(r.lines.find((l) => l.participant === "early")!.exact.toString()).toBe("1000000");
    expect(r.lines.find((l) => l.participant === "late")!.exact.toString()).toBe(late.toString());
    expect(r.totalCents).toBe(BigInt(new D(1_000_000).plus(late).ceil().toFixed(0)));
  });

  it("clear_hurdles computes the amount that pays every capped tier (W3 plan → $1,100,000)", () => {
    const r = runWaterfall({
      tiers: [
        { id: "roc", type: "return_of_capital", classes: ["A"] },
        { id: "pref", type: "preferred_return", classes: ["A"], rate: "0.08" },
        { id: "catchup", type: "catch_up", classes: ["A"], targetGpShare: "0.20" },
        { id: "split", type: "split", classes: ["A"], gpShare: "0.20" },
      ],
      positions: [lp("lp1", "A", 1_000_000)],
      date: "2026-01-01",
      amount: "clear_hurdles",
    });
    expect(r.totalCents).toBe($(1_100_000));
  });

  it("W6: $100.00 across 3 equal positions → 33.34 / 33.33 / 33.33, extra cent to the earliest", () => {
    expect(allocateProRata($(100), [new D(1), new D(1), new D(1)])).toEqual([3334n, 3333n, 3333n]);
    const r = runWaterfall({
      tiers: [{ id: "all", type: "pro_rata", classes: ["A"] }],
      positions: [
        lp("c", "A", 1, "2025-03-01"),
        lp("b", "A", 1, "2025-02-01"),
        lp("a", "A", 1, "2025-02-01"),
      ],
      date: "2026-01-01",
      amount: $(100),
    });
    expect(r.byParticipant.get("a")).toBe(3334n);
    expect(r.byParticipant.get("b")).toBe(3333n);
    expect(r.byParticipant.get("c")).toBe(3333n);
  });

  it("leaves cash unallocated (not silently assigned) when the plan has no uncapped tier", () => {
    const r = runWaterfall({
      tiers: [{ id: "roc", type: "return_of_capital", classes: ["A"] }],
      positions: [lp("lp1", "A", 1_000)],
      date: "2026-01-01",
      amount: $(1_500),
    });
    expect(r.byParticipant.get("lp1")).toBe($(1_000));
    expect(r.unallocatedCents).toBe($(500));
  });
});

describe("5.2 Capital call allocation", () => {
  it("C1: 25% of unfunded across A $500k / B $300k / C $200k", () => {
    const lines = allocateCapitalCall(
      [
        { id: "A", commitmentCents: $(500_000), unfundedCents: $(500_000) },
        { id: "B", commitmentCents: $(300_000), unfundedCents: $(300_000) },
        { id: "C", commitmentCents: $(200_000), unfundedCents: $(200_000) },
      ],
      { mode: "pct_of_unfunded", pct: "0.25" },
    );
    expect(lines.map((l) => l.amountCents)).toEqual([$(125_000), $(75_000), $(50_000)]);
    expect(lines.map((l) => l.unfundedAfterCents)).toEqual([$(375_000), $(225_000), $(150_000)]);
  });

  it("C2: fixed $100,000 across $333,333 / $333,333 / $333,334", () => {
    const lines = allocateCapitalCall(
      [
        { id: "A", commitmentCents: $(333_333), unfundedCents: $(333_333) },
        { id: "B", commitmentCents: $(333_333), unfundedCents: $(333_333) },
        { id: "C", commitmentCents: $(333_334), unfundedCents: $(333_334) },
      ],
      { mode: "fixed_amount", totalCents: $(100_000) },
    );
    expect(lines.map((l) => l.amountCents)).toEqual([$(33_333.3), $(33_333.3), $(33_333.4)]);
    expect(lines.reduce((s, l) => s + l.amountCents, 0n)).toBe($(100_000));
  });
});

describe("5.3 Ownership", () => {
  it("O1: Alice holds 600,000 of 1,000,000 Class A units; Class A owns 70% → 42.0000%", () => {
    const rows = computeOwnership(
      [{ id: "A", classOwnershipPct: "0.70" }],
      [
        { id: "alice", classId: "A", units: "600000" },
        { id: "other", classId: "A", units: "400000" },
      ],
    );
    const alice = rows.find((r) => r.positionId === "alice")!;
    expect(alice.classShare.toString()).toBe("0.6");
    expect(displayPct(alice.projectPct)).toBe("42.0000%");
    expect(storePct(alice.projectPct)).toBe("0.42000000");
  });
});

describe("5.4 Investor performance metrics", () => {
  it("M1: −100,000 / +10,000 / +110,000 → IRR 10.00%, EM 1.20x", () => {
    const irr = xirr([
      { date: "2025-01-01", amount: $(-100_000) },
      { date: "2026-01-01", amount: $(10_000) },
      { date: "2027-01-01", amount: $(110_000) },
    ]);
    expect(irr!.toDecimalPlaces(6).toString()).toBe("0.1");
    expect(
      performance({
        contributedCents: $(100_000),
        distributedCents: $(120_000),
        navCents: 0n,
      }).equityMultiple!.toFixed(2),
    ).toBe("1.20");
  });

  it("M2: paid-in 1,000,000; distributions 300,000; NAV 900,000 → DPI 0.30, RVPI 0.90, TVPI 1.20", () => {
    const p = performance({
      contributedCents: $(1_000_000),
      distributedCents: $(300_000),
      navCents: $(900_000),
    });
    expect(p.dpi!.toFixed(2)).toBe("0.30");
    expect(p.rvpi!.toFixed(2)).toBe("0.90");
    expect(p.tvpi!.toFixed(2)).toBe("1.20");
  });

  it("M3: a single −100,000 cash flow returns IRR = null", () => {
    expect(xirr([{ date: "2025-01-01", amount: $(-100_000) }])).toBeNull();
    expect(
      xirr([
        { date: "2025-01-01", amount: $(-100_000) },
        { date: "2026-01-01", amount: $(-1) },
      ]),
    ).toBeNull();
  });
});
