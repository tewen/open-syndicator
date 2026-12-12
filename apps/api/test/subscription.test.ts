// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  SUBSCRIPTION_STATES,
  allowedTransitions,
  assertTransition,
  countersignBlockers,
  unitsFor,
  type Actor,
  type GateInput,
} from "../src/domain/subscription";

const okGate: GateInput = {
  exemption: "506b",
  entityType: "individual",
  amountCents: 100_000_00n,
  accreditationMethod: "self_cert",
  accreditationStatus: "self_certified",
};

describe("subscription state machine (SUB-01)", () => {
  it("happy path", () => {
    const path: [string, string, Actor][] = [
      ["invited", "started", "lp"],
      ["started", "submitted", "lp"],
      ["submitted", "signed", "lp"],
      ["signed", "countersigned", "gp"],
      ["countersigned", "funding_pending", "gp"],
      ["funding_pending", "funded", "gp"],
      ["funded", "accepted", "gp"],
    ];
    for (const [f, t, by] of path)
      expect(() => assertTransition(f as never, t as never, by, okGate)).not.toThrow();
  });

  it("only the GP can move a subscription to countersigned or beyond", () => {
    for (const from of SUBSCRIPTION_STATES) {
      for (const to of ["countersigned", "funding_pending", "funded", "accepted"] as const) {
        expect(allowedTransitions(from, "lp")).not.toContain(to);
      }
    }
  });

  it("terminal states have no exits", () => {
    for (const s of ["accepted", "declined", "withdrawn", "expired"] as const) {
      for (const by of ["lp", "gp", "system"] as const) expect(allowedTransitions(s, by)).toEqual([]);
    }
  });

  it("cannot skip states", () => {
    expect(() => assertTransition("invited", "signed", "lp")).toThrow();
    expect(() => assertTransition("signed", "funded", "gp")).toThrow();
    expect(() => assertTransition("countersigned", "withdrawn", "lp")).toThrow();
  });

  it("every (state, target, actor) combination is either in the table or rejected", () => {
    let allowed = 0;
    for (const from of SUBSCRIPTION_STATES)
      for (const to of SUBSCRIPTION_STATES)
        for (const by of ["lp", "gp", "system"] as const) {
          const ok = allowedTransitions(from, by).includes(to);
          if (ok && to !== "countersigned") {
            expect(() => assertTransition(from, to, by)).not.toThrow();
            allowed++;
          } else if (!ok) expect(() => assertTransition(from, to, by, okGate)).toThrow();
        }
    expect(allowed).toBeGreaterThan(10);
  });
});

describe("accreditation gate (SUB-02)", () => {
  const c: GateInput = {
    ...okGate,
    exemption: "506c",
    accreditationMethod: "self_cert",
    accreditationStatus: "self_certified",
  };
  it("506(c) self-certification is not enough", () => {
    expect(countersignBlockers(c)).toHaveLength(1);
    expect(() => assertTransition("signed", "countersigned", "gp", c)).toThrow(/506\(c\)/);
  });
  it("506(c) verified passes", () => {
    expect(countersignBlockers({ ...c, accreditationStatus: "verified" })).toEqual([]);
  });
  it("506(c) minimum-investment path: $200k natural person, $1M entity, with both representations", () => {
    const reps = { accredited: true, notThirdPartyFinanced: true };
    const mi = { ...c, accreditationMethod: "min_investment" as const, minInvestmentReps: reps };
    expect(countersignBlockers({ ...mi, amountCents: 200_000_00n })).toEqual([]);
    expect(countersignBlockers({ ...mi, amountCents: 199_999_99n })).toHaveLength(1);
    expect(countersignBlockers({ ...mi, entityType: "llc", amountCents: 999_999_99n })).toHaveLength(1);
    expect(countersignBlockers({ ...mi, entityType: "llc", amountCents: 1_000_000_00n })).toEqual([]);
    expect(
      countersignBlockers({
        ...mi,
        amountCents: 500_000_00n,
        minInvestmentReps: { accredited: true, notThirdPartyFinanced: false },
      }),
    ).toHaveLength(1);
  });
  it("an unresolved KYC hit blocks countersigning", () => {
    expect(countersignBlockers({ ...okGate, kycHitUnresolved: true })).toHaveLength(1);
  });
});

describe("units on acceptance", () => {
  it("units = amount / unit price", () => {
    expect(unitsFor(100_000_00n, 1_00n)).toBe("100000.00000000");
    expect(unitsFor(100_000_00n, 3_00n)).toBe("33333.33333333");
  });
});
