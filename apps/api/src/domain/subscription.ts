// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Subscription state machine (SUB-01) and accreditation gate (SUB-02). Pure: no I/O.
 *
 * invited → started → submitted → signed → countersigned → funding_pending → funded → accepted
 * Side branches: declined (GP), withdrawn (LP, before countersign), expired (system, before signed).
 * Only the GP can move a subscription to countersigned or beyond.
 */

export const SUBSCRIPTION_STATES = [
  "invited",
  "started",
  "submitted",
  "signed",
  "countersigned",
  "funding_pending",
  "funded",
  "accepted",
  "declined",
  "withdrawn",
  "expired",
] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export type Actor = "lp" | "gp" | "system";

interface Transition {
  from: SubscriptionState[];
  to: SubscriptionState;
  by: Actor[];
}

const TRANSITIONS: Transition[] = [
  { from: ["invited"], to: "started", by: ["lp"] },
  { from: ["started"], to: "submitted", by: ["lp"] },
  { from: ["submitted"], to: "started", by: ["lp", "gp"] }, // reopen for edits before signing
  // GP reopens a signed subscription for corrections. The route voids existing signatures (SUB-01 Sec).
  { from: ["signed"], to: "started", by: ["gp"] },
  { from: ["submitted"], to: "signed", by: ["lp"] },
  { from: ["signed"], to: "countersigned", by: ["gp"] },
  { from: ["countersigned"], to: "funding_pending", by: ["gp", "system"] },
  { from: ["funding_pending"], to: "funded", by: ["gp"] },
  { from: ["funded"], to: "accepted", by: ["gp"] },
  { from: ["invited", "started", "submitted", "signed"], to: "declined", by: ["gp"] },
  { from: ["invited", "started", "submitted", "signed"], to: "withdrawn", by: ["lp", "gp"] },
  { from: ["invited", "started", "submitted"], to: "expired", by: ["system"] },
];

export class TransitionError extends Error {
  constructor(
    readonly from: SubscriptionState,
    readonly to: SubscriptionState,
    readonly reason: string,
  ) {
    super(`Cannot move subscription from ${from} to ${to}: ${reason}`);
  }
}

export function allowedTransitions(from: SubscriptionState, by: Actor): SubscriptionState[] {
  return TRANSITIONS.filter((t) => t.from.includes(from) && t.by.includes(by)).map((t) => t.to);
}

export interface GateInput {
  exemption: "506b" | "506c";
  entityType: string;
  amountCents: bigint;
  accreditationMethod: "self_cert" | "third_party" | "min_investment" | null;
  accreditationStatus: string;
  /** SUB-02: written representations for the minimum-investment path. */
  minInvestmentReps?: { accredited: boolean; notThirdPartyFinanced: boolean } | null;
  /** SUB-03 (P1): an unresolved sanctions/KYC hit blocks countersigning. */
  kycHitUnresolved?: boolean;
}

/**
 * 506(c) minimum-investment path (SEC staff no-action letter, March 12, 2025):
 * at least $200,000 for natural persons or $1,000,000 for entities, plus written representations of
 * accredited status and that the investment is not third-party financed for this purpose.
 */
export const MIN_INVESTMENT_NATURAL_PERSON_CENTS = 200_000_00n;
export const MIN_INVESTMENT_ENTITY_CENTS = 1_000_000_00n;
const NATURAL_PERSON_TYPES = new Set(["individual", "joint", "ira", "sdira"]);

export function minInvestmentThreshold(entityType: string): bigint {
  return NATURAL_PERSON_TYPES.has(entityType)
    ? MIN_INVESTMENT_NATURAL_PERSON_CENTS
    : MIN_INVESTMENT_ENTITY_CENTS;
}

/** SUB-02 AC: a 506(c) subscription cannot reach countersigned without verification or a valid min-investment rep. */
export function countersignBlockers(g: GateInput): string[] {
  const blockers: string[] = [];
  if (g.kycHitUnresolved) blockers.push("KYC/sanctions screening has an unresolved hit");
  if (g.exemption === "506c") {
    const verified = g.accreditationStatus === "verified";
    const minPath =
      g.accreditationMethod === "min_investment" &&
      g.amountCents >= minInvestmentThreshold(g.entityType) &&
      g.minInvestmentReps?.accredited === true &&
      g.minInvestmentReps?.notThirdPartyFinanced === true;
    if (!verified && !minPath) {
      blockers.push("506(c) requires verified accreditation or a valid minimum-investment representation");
    }
  } else if (g.accreditationMethod === null && g.accreditationStatus === "none") {
    blockers.push("506(b) requires an accreditation self-certification (or a sophisticated-investor flag)");
  }
  return blockers;
}

export function assertTransition(
  from: SubscriptionState,
  to: SubscriptionState,
  by: Actor,
  gate?: GateInput,
): void {
  if (!allowedTransitions(from, by).includes(to)) {
    throw new TransitionError(from, to, `not allowed for ${by}`);
  }
  if (to === "countersigned") {
    if (!gate) throw new TransitionError(from, to, "missing compliance gate input");
    const b = countersignBlockers(gate);
    if (b.length) throw new TransitionError(from, to, b.join("; "));
  }
}

/** Units issued on acceptance: amount / unit price, exact to 8 decimals (SUB-01 AC). */
export function unitsFor(amountCents: bigint, unitPriceCents: bigint): string {
  if (unitPriceCents <= 0n) throw new Error("unit price must be positive");
  const scaled = (amountCents * 100_000_000n) / unitPriceCents; // truncate at 8 dp
  const whole = scaled / 100_000_000n;
  const frac = (scaled % 100_000_000n).toString().padStart(8, "0");
  return `${whole}.${frac}`;
}
