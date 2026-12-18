// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec, ONE, ZERO, sum } from "./decimal";
import { type DayCount, type IsoDate, compareDates, yearFraction } from "./dates";

/** A dated cash flow from the investor's perspective: contributions negative, distributions positive. */
export interface CashFlow {
  date: IsoDate;
  amount: Dec | bigint | string;
}

const toDec = (v: Dec | bigint | string): Dec => new D(typeof v === "bigint" ? v.toString() : v);

interface Normalized {
  t: Dec;
  cf: Dec;
}

function normalize(flows: readonly CashFlow[], dayCount: DayCount): Normalized[] {
  const sorted = [...flows].sort((a, b) => compareDates(a.date, b.date));
  const t0 = sorted[0]!.date;
  return sorted.map((f) => ({ t: yearFraction(t0, f.date, dayCount), cf: toDec(f.amount) }));
}

function npv(rate: Dec, flows: readonly Normalized[]): Dec {
  const base = ONE.plus(rate);
  return sum(flows.map(({ t, cf }) => cf.dividedBy(base.pow(t))));
}

function dnpv(rate: Dec, flows: readonly Normalized[]): Dec {
  const base = ONE.plus(rate);
  return sum(
    flows.map(({ t, cf }) =>
      cf
        .times(t)
        .negated()
        .dividedBy(base.pow(t.plus(1))),
    ),
  );
}

/**
 * XIRR (spec §5.4): solve Σ CF_k / (1+r)^(yearFraction(d0, d_k)) = 0.
 * Newton's method with a bisection fallback. Returns null when the flows never change sign
 * (test M3) or no root is found in (-99.99%, 1,000,000%).
 * Default day count is Act/365; Act/Act is available to match the IRR convention some GPs expect.
 */
export function xirr(flows: readonly CashFlow[], dayCount: DayCount = "act365"): Dec | null {
  if (flows.length < 2) return null;
  const n = normalize(flows, dayCount);
  const hasPos = n.some((f) => f.cf.isPositive() && !f.cf.isZero());
  const hasNeg = n.some((f) => f.cf.isNegative() && !f.cf.isZero());
  if (!hasPos || !hasNeg) return null;

  const tol = new D("1e-12");
  // Newton
  let r = new D("0.1");
  for (let i = 0; i < 100; i++) {
    const f = npv(r, n);
    if (f.abs().lessThan(tol)) return r;
    const df = dnpv(r, n);
    if (df.isZero()) break;
    const next = r.minus(f.dividedBy(df));
    if (!next.isFinite() || next.lessThanOrEqualTo(-1)) break;
    if (next.minus(r).abs().lessThan(tol)) return next;
    r = next;
  }
  // Bisection fallback
  let lo = new D("-0.9999");
  let hi = new D("10000");
  let flo = npv(lo, n);
  const fhi = npv(hi, n);
  if (flo.isPositive() === fhi.isPositive()) return null;
  for (let i = 0; i < 400; i++) {
    const mid = lo.plus(hi).dividedBy(2);
    const fm = npv(mid, n);
    if (fm.abs().lessThan(tol) || hi.minus(lo).lessThan(tol)) return mid;
    if (fm.isPositive() === flo.isPositive()) {
      lo = mid;
      flo = fm;
    } else {
      hi = mid;
    }
  }
  return lo.plus(hi).dividedBy(2);
}

export interface PerformanceInput {
  /** Σ contributions (paid-in), cents. */
  contributedCents: bigint;
  /** Σ distributions, cents. */
  distributedCents: bigint;
  /** Current NAV / value of remaining interest, cents. */
  navCents: bigint;
}

export interface Performance {
  equityMultiple: Dec | null;
  dpi: Dec | null;
  rvpi: Dec | null;
  tvpi: Dec | null;
}

/**
 * EM = Σ distributions / Σ contributions; DPI = Σ distributions / paid-in;
 * RVPI = NAV / paid-in; TVPI = DPI + RVPI. Null when nothing has been paid in.
 */
export function performance(input: PerformanceInput): Performance {
  if (input.contributedCents === 0n) return { equityMultiple: null, dpi: null, rvpi: null, tvpi: null };
  const paidIn = new D(input.contributedCents.toString());
  const dpi = new D(input.distributedCents.toString()).dividedBy(paidIn);
  const rvpi = new D(input.navCents.toString()).dividedBy(paidIn);
  return { equityMultiple: dpi, dpi, rvpi, tvpi: dpi.plus(rvpi) };
}

/**
 * Cash-on-cash, annual (standard definition): operating distributions in the period / contributed capital.
 */
export function cashOnCashAnnual(operatingDistributionsCents: bigint, contributedCents: bigint): Dec | null {
  if (contributedCents === 0n) return null;
  return new D(operatingDistributionsCents.toString()).dividedBy(contributedCents.toString());
}

/**
 * Cash-on-cash, "multiple per year" variant: equity multiple divided by years elapsed.
 * Some platforms use this for cash-on-cash hurdles; it is labeled separately on purpose (spec §5.4).
 */
export function cashOnCashMultiplePerYear(
  equityMultiple: Dec,
  start: IsoDate,
  asOf: IsoDate,
  dayCount: DayCount = "act365",
): Dec | null {
  const years = yearFraction(start, asOf, dayCount);
  if (years.lessThanOrEqualTo(ZERO)) return null;
  return equityMultiple.dividedBy(years);
}
