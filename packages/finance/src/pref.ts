// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, ZERO, decMin } from "./decimal";
import { type DayCount, type IsoDate, addMonths, compareDates, yearFraction } from "./dates";

export type Compounding = "none" | "monthly" | "quarterly" | "annual";
/**
 * When pref compounds. "anniversary" (default): every 1/3/12 months from the accrual start.
 * "calendar": at calendar month, quarter or year ends, i.e. on the 1st of Jan/Apr/Jul/Oct for quarterly.
 */
export type CompoundingAnchor = "anniversary" | "calendar";

/** A dated event on one position that changes its pref base. Amounts are cents. */
export type PrefEvent =
  | { date: IsoDate; kind: "contribution"; amount: bigint }
  | { date: IsoDate; kind: "return_of_capital"; amount: bigint }
  | { date: IsoDate; kind: "pref_paid"; amount: bigint };

export interface PrefTerms {
  /** Annual rate, e.g. "0.08". */
  rate: Dec | string;
  compounding: Compounding;
  /** Default "anniversary". */
  compoundingAnchor?: CompoundingAnchor;
  dayCount: DayCount;
  /** Optional start-date override (DIST-01): ignore accrual before this date. */
  startDate?: IsoDate;
}

export interface PrefState {
  /** Contributed capital not yet returned, in cents (exact). */
  unreturnedCapital: Dec;
  /** Pref accrued but not yet paid, in cents (exact, unrounded). */
  unpaidPref: Dec;
  /** Total pref accrued since inception (paid + unpaid), in cents. */
  accruedToDate: Dec;
}

/** First day of the calendar period (of `months` length, aligned to January) containing `date`. */
function calendarPeriodStart(date: IsoDate, months: number): IsoDate {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const startMonth = Math.floor((m - 1) / months) * months + 1;
  return `${String(y).padStart(4, "0")}-${String(startMonth).padStart(2, "0")}-01`;
}

const STEP_MONTHS: Record<Exclude<Compounding, "none">, number> = { monthly: 1, quarterly: 3, annual: 12 };

/**
 * Accrue preferred return on a position up to `asOf` (spec §5.1).
 *
 * Simple: Σ over each capital-balance period of balance × rate × yearFraction.
 * Compounding: at each compounding date (anniversaries of the accrual start in 1/3/12-month steps, or
 * calendar period ends), unpaid accrued pref is added to the base that earns pref.
 * Pref payments reduce unpaid pref; return of capital reduces the capital base.
 * Events dated on `asOf` are applied (a distribution on the as-of date is accounted for).
 */
export function accruePref(events: readonly PrefEvent[], terms: PrefTerms, asOf: IsoDate): PrefState {
  const rate = new D(terms.rate);
  const sorted = [...events]
    .filter((e) => compareDates(e.date, asOf) <= 0)
    .sort((a, b) => compareDates(a.date, b.date));

  let capital = ZERO;
  let compoundedPref = ZERO; // unpaid pref that has been capitalized into the base
  let periodPref = ZERO; // unpaid pref accrued since the last compounding date
  let accruedTotal = ZERO;

  const first = sorted[0];
  if (!first) return { unreturnedCapital: ZERO, unpaidPref: ZERO, accruedToDate: ZERO };

  const accrualStart =
    terms.startDate && compareDates(terms.startDate, first.date) > 0 ? terms.startDate : first.date;
  let cursor: IsoDate = first.date;

  // Compounding dates strictly after the accrual start, up to and including asOf.
  const compoundDates: IsoDate[] = [];
  if (terms.compounding !== "none") {
    const step = STEP_MONTHS[terms.compounding];
    // Calendar periods end at the start of the next month, quarter or year (Act day counts then
    // cover the whole period, e.g. 2025-01-01 → 2025-04-01 is Q1).
    const anchor =
      terms.compoundingAnchor === "calendar" ? calendarPeriodStart(accrualStart, step) : accrualStart;
    for (let k = 1; ; k++) {
      const d = addMonths(anchor, step * k);
      if (compareDates(d, asOf) > 0) break;
      compoundDates.push(d);
    }
  }

  const accrueTo = (to: IsoDate) => {
    const from = compareDates(cursor, accrualStart) < 0 ? accrualStart : cursor;
    if (compareDates(to, from) > 0) {
      const base = capital.plus(compoundedPref);
      const accrual = base.times(rate).times(yearFraction(from, to, terms.dayCount));
      periodPref = periodPref.plus(accrual);
      accruedTotal = accruedTotal.plus(accrual);
    }
    if (compareDates(to, cursor) > 0) cursor = to;
  };

  // Merge events and compounding dates in date order; on the same date, compound first.
  type Step = { date: IsoDate; compound: true } | { date: IsoDate; compound: false; event: PrefEvent };
  const steps: Step[] = [
    ...compoundDates.map((date): Step => ({ date, compound: true })),
    ...sorted.map((event): Step => ({ date: event.date, compound: false, event })),
  ].sort((a, b) => compareDates(a.date, b.date) || (a.compound === b.compound ? 0 : a.compound ? -1 : 1));

  for (const step of steps) {
    accrueTo(step.date);
    if (step.compound) {
      compoundedPref = compoundedPref.plus(periodPref);
      periodPref = ZERO;
      continue;
    }
    const amount = new D(step.event.amount.toString());
    switch (step.event.kind) {
      case "contribution":
        capital = capital.plus(amount);
        break;
      case "return_of_capital":
        capital = capital.minus(amount);
        if (capital.isNegative()) throw new Error("Return of capital exceeds contributed capital");
        break;
      case "pref_paid": {
        // Pay down the most recent (uncompounded) accrual first, then compounded pref.
        const fromPeriod = decMin(amount, periodPref);
        periodPref = periodPref.minus(fromPeriod);
        compoundedPref = compoundedPref.minus(amount.minus(fromPeriod));
        if (compoundedPref.isNegative()) throw new Error("Pref paid exceeds accrued pref");
        break;
      }
    }
  }
  accrueTo(asOf);

  return {
    unreturnedCapital: capital,
    unpaidPref: compoundedPref.plus(periodPref),
    accruedToDate: accruedTotal,
  };
}
