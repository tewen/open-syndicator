// SPDX-License-Identifier: AGPL-3.0-only
import { D, type Dec } from "./decimal";

/** Calendar dates are ISO strings "YYYY-MM-DD", interpreted in UTC. No time zones in money math. */
export type IsoDate = string;

export type DayCount = "act365" | "act360" | "30_360" | "actact";

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIso(date: IsoDate): { y: number; m: number; d: number } {
  const match = ISO.exec(date);
  if (!match) throw new Error(`Invalid ISO date: ${date}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date: ${date}`);
  }
  return { y, m, d };
}

/** Days since 1970-01-01. */
export function epochDay(date: IsoDate): number {
  const { y, m, d } = parseIso(date);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

export function fromEpochDay(day: number): IsoDate {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetween(start: IsoDate, end: IsoDate): number {
  return epochDay(end) - epochDay(start);
}

export function compareDates(a: IsoDate, b: IsoDate): number {
  return epochDay(a) - epochDay(b);
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Add months, clamping the day to the end of the target month (e.g. Jan 31 + 1m → Feb 28/29). */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const { y, m, d } = parseIso(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

/**
 * Year fraction between two dates under a day-count convention.
 * - act365: actual days / 365 (fixed)
 * - act360: actual days / 360
 * - 30_360: US 30/360 (bond basis)
 * - actact: Actual/Actual ISDA — days falling in each calendar year divided by that year's length
 */
export function yearFraction(start: IsoDate, end: IsoDate, dayCount: DayCount): Dec {
  if (compareDates(end, start) < 0) return yearFraction(end, start, dayCount).negated();
  switch (dayCount) {
    case "act365":
      return new D(daysBetween(start, end)).dividedBy(365);
    case "act360":
      return new D(daysBetween(start, end)).dividedBy(360);
    case "30_360": {
      const s = parseIso(start);
      const e = parseIso(end);
      const d1 = s.d === 31 ? 30 : s.d;
      const d2 = e.d === 31 && d1 >= 30 ? 30 : e.d;
      return new D(360 * (e.y - s.y) + 30 * (e.m - s.m) + (d2 - d1)).dividedBy(360);
    }
    case "actact": {
      const s = parseIso(start);
      const e = parseIso(end);
      if (s.y === e.y) return new D(daysBetween(start, end)).dividedBy(isLeap(s.y) ? 366 : 365);
      let frac = new D(daysBetween(start, `${s.y + 1}-01-01`)).dividedBy(isLeap(s.y) ? 366 : 365);
      frac = frac.plus(e.y - s.y - 1);
      frac = frac.plus(new D(daysBetween(`${e.y}-01-01`, end)).dividedBy(isLeap(e.y) ? 366 : 365));
      return frac;
    }
  }
}
