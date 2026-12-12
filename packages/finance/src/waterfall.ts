// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, ONE, ZERO, decMax, decMin, sum } from "./decimal";
import { proRataExact, roundLargestRemainder } from "./allocate";
import { type DayCount, type IsoDate, compareDates, yearFraction } from "./dates";
import { type Compounding, type CompoundingAnchor, type PrefEvent, accruePref } from "./pref";

/**
 * Configurable distribution waterfall engine (spec DIST-01, §5.1).
 *
 * All math is exact decimal (in cents). Rounding happens once, at the end, over every line item
 * with the largest remainder method, so line items always sum to the distribution total.
 */

export type TierType =
  | "return_of_capital"
  | "preferred_return"
  | "catch_up"
  | "split"
  | "irr_hurdle"
  | "multiple_hurdle"
  | "pro_rata"
  | "mgmt_fee"
  | "custom";

export type AllocationMode = "individual" | "pro_rata";

export interface WaterfallTier {
  id: string;
  type: TierType;
  /** LP equity classes participating in this tier. */
  classes: string[];
  /** Fraction of tier cash paid to the GP (promote). LP gets the rest. Default 0; catch_up default 1. */
  gpShare?: string;
  /**
   * preferred_return: annual pref rate. irr_hurdle: target IRR. multiple_hurdle: target multiple (e.g. "1.5").
   * mgmt_fee: annual fee rate on contributed capital (alternative to feeCents).
   */
  rate?: string;
  compounding?: Compounding;
  /** preferred_return: compound on anniversaries of the accrual start (default) or calendar period ends. */
  compoundingAnchor?: CompoundingAnchor;
  dayCount?: DayCount;
  /** Optional accrual start-date override. */
  startDate?: IsoDate;
  /** Default "pro_rata". */
  allocationMode?: AllocationMode;
  /** pro_rata weighting basis. Default "contributed". */
  weightBy?: "contributed" | "units";
  /** catch_up: the GP's target share of profits (e.g. "0.20"). */
  targetGpShare?: string;
  /** mgmt_fee: fixed fee amount for this distribution, cents. */
  feeCents?: bigint;
  /** mgmt_fee with rate: accrue from this date (usually the last fee date). */
  feeFromDate?: IsoDate;
  /** custom: optional cap on total tier cash, cents. */
  capCents?: bigint;
  /** Optional fixed split of the LP portion between classes, e.g. { A: "0.6", B: "0.4" }. */
  classSplit?: Record<string, string>;
}

export type LedgerKind = "contribution" | "return_of_capital" | "pref_paid" | "profit";

/** A dated ledger entry for one position. Amounts are positive cents. */
export interface LedgerEntry {
  date: IsoDate;
  kind: LedgerKind;
  amount: bigint;
}

export interface WaterfallPosition {
  id: string;
  classId: string;
  effectiveDate: IsoDate;
  units?: string;
  /** History before this distribution. */
  ledger: LedgerEntry[];
}

export interface WaterfallInput {
  tiers: WaterfallTier[];
  positions: WaterfallPosition[];
  date: IsoDate;
  /** Distribution amount in cents, or "clear_hurdles" to compute the amount that pays down all capped tiers. */
  amount: bigint | "clear_hurdles";
  /** GP promote received in prior distributions (for catch-up), cents. */
  priorGpProfitCents?: bigint;
}

export interface WaterfallLine {
  tierId: string;
  tierType: TierType;
  /** Position ID, or "gp" for the sponsor/promote. */
  participant: string;
  /** How the line should be booked on the position ledger. */
  kind: Exclude<LedgerKind, "contribution"> | "gp_promote" | "mgmt_fee";
  exact: Dec;
  cents: bigint;
}

export interface WaterfallResult {
  totalCents: bigint;
  lines: WaterfallLine[];
  /** Cash not absorbed by any tier (only when the plan has no uncapped tier). */
  unallocatedCents: bigint;
  byParticipant: Map<string, bigint>;
  byTier: Map<string, { lp: bigint; gp: bigint }>;
}

interface RunState {
  /** Per-position amounts allocated earlier in this run, by ledger kind. */
  alloc: Map<string, { roc: Dec; pref: Dec; profit: Dec }>;
  lpProfitThisRun: Dec;
  gpProfitThisRun: Dec;
}

const GP = "gp";

function cents(v: bigint): Dec {
  return new D(v.toString());
}

function positionContributed(p: WaterfallPosition): Dec {
  return sum(p.ledger.filter((e) => e.kind === "contribution").map((e) => cents(e.amount)));
}

function weightOf(p: WaterfallPosition, tier: WaterfallTier): Dec {
  if ((tier.weightBy ?? "contributed") === "units") {
    if (p.units === undefined) throw new Error(`Position ${p.id} has no units for unit weighting`);
    return new D(p.units);
  }
  return positionContributed(p);
}

/** Pref events from the position's history. This run's allocations are dated today and are netted separately. */
function prefEvents(p: WaterfallPosition): PrefEvent[] {
  return p.ledger.flatMap((e): PrefEvent[] =>
    e.kind === "profit" ? [] : [{ date: e.date, kind: e.kind, amount: e.amount }],
  );
}

function unreturnedCapital(p: WaterfallPosition, state: RunState): Dec {
  const returned = sum(p.ledger.filter((e) => e.kind === "return_of_capital").map((e) => cents(e.amount)));
  return decMax(ZERO, positionContributed(p).minus(returned).minus(state.alloc.get(p.id)!.roc));
}

function unpaidPref(p: WaterfallPosition, tier: WaterfallTier, state: RunState, date: IsoDate): Dec {
  if (!tier.rate) throw new Error(`Tier ${tier.id}: preferred_return requires rate`);
  const s = accruePref(
    prefEvents(p),
    {
      rate: tier.rate,
      compounding: tier.compounding ?? "none",
      ...(tier.compoundingAnchor ? { compoundingAnchor: tier.compoundingAnchor } : {}),
      dayCount: tier.dayCount ?? "act365",
      ...(tier.startDate ? { startDate: tier.startDate } : {}),
    },
    date,
  );
  // Capital returned earlier in this run is dated today, so it does not change accrual to today.
  return decMax(ZERO, s.unpaidPref.minus(state.alloc.get(p.id)!.pref));
}

/** Dated investor cash flows for the given positions (contributions negative, distributions positive). */
function investorFlows(ps: readonly WaterfallPosition[]): { date: IsoDate; cf: Dec }[] {
  return ps.flatMap((p) =>
    p.ledger.map((e) => ({
      date: e.date,
      cf: e.kind === "contribution" ? cents(e.amount).negated() : cents(e.amount),
    })),
  );
}

function allocatedThisRun(ps: readonly WaterfallPosition[], state: RunState): Dec {
  return sum(
    ps.map((p) => {
      const a = state.alloc.get(p.id)!;
      return a.roc.plus(a.pref).plus(a.profit);
    }),
  );
}

/**
 * Cash the LPs must receive on `date` (beyond flows already in history) for their IRR to reach `rate`.
 * Exact closed form: at a fixed rate, NPV is linear in the final cash flow, so
 *   X = −Σ CF_k × (1 + r)^yearFraction(d_k, date).
 * This meets the spec's $0.01 bisection tolerance exactly, without iteration.
 */
function irrNeed(
  ps: readonly WaterfallPosition[],
  rate: Dec,
  dayCount: DayCount,
  date: IsoDate,
  state: RunState,
): Dec {
  const base = ONE.plus(rate);
  const fv = sum(
    investorFlows(ps)
      .filter((f) => compareDates(f.date, date) <= 0)
      .map((f) => f.cf.times(base.pow(yearFraction(f.date, date, dayCount)))),
  );
  return decMax(ZERO, fv.negated().minus(allocatedThisRun(ps, state)));
}

function multipleNeed(ps: readonly WaterfallPosition[], multiple: Dec, state: RunState): Dec {
  const contributed = sum(ps.map(positionContributed));
  const distributed = sum(
    ps.flatMap((p) => p.ledger.filter((e) => e.kind !== "contribution").map((e) => cents(e.amount))),
  );
  return decMax(ZERO, contributed.times(multiple).minus(distributed).minus(allocatedThisRun(ps, state)));
}

function priorLpProfit(ps: readonly WaterfallPosition[]): Dec {
  return sum(
    ps.flatMap((p) =>
      p.ledger.filter((e) => e.kind === "pref_paid" || e.kind === "profit").map((e) => cents(e.amount)),
    ),
  );
}

/** Split an LP amount across positions by weight, honoring an optional fixed class split. */
function splitByWeight(amount: Dec, ps: readonly WaterfallPosition[], tier: WaterfallTier): Dec[] {
  if (amount.isZero()) return ps.map(() => ZERO);
  if (!tier.classSplit)
    return proRataExact(
      amount,
      ps.map((p) => weightOf(p, tier)),
    );
  const out = ps.map(() => ZERO);
  const totalSplit = sum(Object.values(tier.classSplit).map((v) => new D(v)));
  for (const [classId, share] of Object.entries(tier.classSplit)) {
    const idx = ps.map((p, i) => (p.classId === classId ? i : -1)).filter((i) => i >= 0);
    if (idx.length === 0) continue;
    const classAmount = amount.times(share).dividedBy(totalSplit);
    const parts = proRataExact(
      classAmount,
      idx.map((i) => weightOf(ps[i]!, tier)),
    );
    idx.forEach((i, k) => (out[i] = parts[k]!));
  }
  return out;
}

/** Run the waterfall. Positions are processed in tie-break order: effective date, then ID. */
export function runWaterfall(input: WaterfallInput): WaterfallResult {
  const positions = [...input.positions].sort(
    (a, b) => compareDates(a.effectiveDate, b.effectiveDate) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const clearMode = input.amount === "clear_hurdles";
  let remaining = clearMode ? new D("1e30") : cents(input.amount as bigint);
  if (remaining.isNegative()) throw new Error("Distribution amount must be non-negative");

  const state: RunState = {
    alloc: new Map(positions.map((p) => [p.id, { roc: ZERO, pref: ZERO, profit: ZERO }])),
    lpProfitThisRun: ZERO,
    gpProfitThisRun: ZERO,
  };
  const exactLines: Omit<WaterfallLine, "cents">[] = [];

  for (const tier of input.tiers) {
    if (remaining.isZero()) break;
    const ps = positions.filter((p) => tier.classes.includes(p.classId));
    const mode = tier.allocationMode ?? "pro_rata";
    const gpShare = new D(tier.gpShare ?? (tier.type === "catch_up" ? "1" : "0"));
    if (gpShare.isNegative() || gpShare.greaterThan(1))
      throw new Error(`Tier ${tier.id}: gpShare out of range`);
    const lpShare = ONE.minus(gpShare);

    // LP need per position (individual) or in aggregate (pro_rata). null = uncapped tier.
    let needs: Dec[] | null = null;
    let tierCap: Dec | null = null;

    switch (tier.type) {
      case "return_of_capital":
        needs = ps.map((p) => unreturnedCapital(p, state));
        break;
      case "preferred_return":
        needs = ps.map((p) => unpaidPref(p, tier, state, input.date));
        break;
      case "irr_hurdle": {
        if (!tier.rate) throw new Error(`Tier ${tier.id}: irr_hurdle requires rate`);
        const rate = new D(tier.rate);
        const dc = tier.dayCount ?? "act365";
        needs =
          mode === "individual"
            ? ps.map((p) => irrNeed([p], rate, dc, input.date, state))
            : [irrNeed(ps, rate, dc, input.date, state)];
        break;
      }
      case "multiple_hurdle": {
        if (!tier.rate) throw new Error(`Tier ${tier.id}: multiple_hurdle requires rate`);
        const m = new D(tier.rate);
        needs =
          mode === "individual" ? ps.map((p) => multipleNeed([p], m, state)) : [multipleNeed(ps, m, state)];
        break;
      }
      case "catch_up": {
        if (!tier.targetGpShare) throw new Error(`Tier ${tier.id}: catch_up requires targetGpShare`);
        const s = new D(tier.targetGpShare);
        if (gpShare.lessThanOrEqualTo(s))
          throw new Error(`Tier ${tier.id}: catch-up gpShare must exceed target`);
        const lpProfit = priorLpProfit(positions).plus(state.lpProfitThisRun);
        const gpProfit = cents(input.priorGpProfitCents ?? 0n).plus(state.gpProfitThisRun);
        // GP + g·C = s·(LP + GP + C)  →  C = (s·(LP + GP) − GP) / (g − s)
        tierCap = decMax(ZERO, s.times(lpProfit.plus(gpProfit)).minus(gpProfit).dividedBy(gpShare.minus(s)));
        break;
      }
      case "mgmt_fee": {
        let fee: Dec;
        if (tier.feeCents !== undefined) fee = cents(tier.feeCents);
        else if (tier.rate && tier.feeFromDate)
          fee = sum(ps.map(positionContributed))
            .times(tier.rate)
            .times(yearFraction(tier.feeFromDate, input.date, tier.dayCount ?? "act365"));
        else throw new Error(`Tier ${tier.id}: mgmt_fee requires feeCents or rate + feeFromDate`);
        tierCap = decMax(ZERO, fee);
        break;
      }
      case "custom":
        if (tier.capCents !== undefined) tierCap = cents(tier.capCents);
        break;
      case "split":
      case "pro_rata":
        break;
    }

    if (needs) {
      if (lpShare.isZero()) throw new Error(`Tier ${tier.id}: an LP-hurdle tier needs a non-zero LP share`);
      tierCap = sum(needs).dividedBy(lpShare);
    }
    if (tierCap === null && clearMode) break; // first uncapped tier: all hurdles are cleared

    const tierCash = tierCap === null ? remaining : decMin(remaining, tierCap);
    if (tierCash.isZero()) continue;
    remaining = remaining.minus(tierCash);

    const gpAmount = tier.type === "mgmt_fee" ? tierCash : tierCash.times(gpShare);
    const lpAmount = tierCash.minus(gpAmount);

    let lpParts: Dec[];
    if (needs && needs.length === ps.length && mode === "individual") {
      // Each investor up to its own hurdle; when cash is short, pro rata by remaining need.
      lpParts = tierCash.equals(tierCap!) ? needs : proRataExact(lpAmount, needs);
    } else if (ps.length === 0) {
      if (!lpAmount.isZero())
        throw new Error(`Tier ${tier.id}: no positions in classes ${tier.classes.join(",")}`);
      lpParts = [];
    } else {
      lpParts = splitByWeight(lpAmount, ps, tier);
    }

    const lineKind: WaterfallLine["kind"] =
      tier.type === "return_of_capital"
        ? "return_of_capital"
        : tier.type === "preferred_return"
          ? "pref_paid"
          : "profit";

    ps.forEach((p, i) => {
      const amt = lpParts[i]!;
      if (amt.isZero()) return;
      const a = state.alloc.get(p.id)!;
      if (lineKind === "return_of_capital") a.roc = a.roc.plus(amt);
      else if (lineKind === "pref_paid") a.pref = a.pref.plus(amt);
      else a.profit = a.profit.plus(amt);
      if (lineKind !== "return_of_capital") state.lpProfitThisRun = state.lpProfitThisRun.plus(amt);
      exactLines.push({
        tierId: tier.id,
        tierType: tier.type,
        participant: p.id,
        kind: lineKind,
        exact: amt,
      });
    });
    if (!gpAmount.isZero()) {
      if (tier.type !== "mgmt_fee") state.gpProfitThisRun = state.gpProfitThisRun.plus(gpAmount);
      exactLines.push({
        tierId: tier.id,
        tierType: tier.type,
        participant: GP,
        kind: tier.type === "mgmt_fee" ? "mgmt_fee" : "gp_promote",
        exact: gpAmount,
      });
    }
  }

  let totalCents: bigint;
  let unallocatedExact: Dec;
  if (clearMode) {
    const needed = sum(exactLines.map((l) => l.exact));
    totalCents = BigInt(needed.ceil().toFixed(0));
    // Any fractional cent from rounding the total up is left unallocated rather than over-paying.
    unallocatedExact = cents(totalCents).minus(needed);
  } else {
    totalCents = input.amount as bigint;
    unallocatedExact = remaining;
  }

  const rounded = roundLargestRemainder([...exactLines.map((l) => l.exact), unallocatedExact], totalCents);
  const lines: WaterfallLine[] = exactLines.map((l, i) => ({ ...l, cents: rounded[i]! }));
  const unallocatedCents = rounded[rounded.length - 1]!;

  const byParticipant = new Map<string, bigint>();
  const byTier = new Map<string, { lp: bigint; gp: bigint }>();
  for (const l of lines) {
    byParticipant.set(l.participant, (byParticipant.get(l.participant) ?? 0n) + l.cents);
    const t = byTier.get(l.tierId) ?? { lp: 0n, gp: 0n };
    if (l.participant === GP) t.gp += l.cents;
    else t.lp += l.cents;
    byTier.set(l.tierId, t);
  }
  return { totalCents, lines, unallocatedCents, byParticipant, byTier };
}
