// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Exact formatting for decimal strings from the API (rates, multiples, IRR, ownership). String
 * math only: values are never converted to JS floats.
 */

const DEC_RE = /^(-?)(\d*)(?:\.(\d*))?$/;

interface Parts {
  negative: boolean;
  whole: string;
  frac: string;
}

function parse(value: string): Parts | null {
  const m = DEC_RE.exec(value.trim());
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return null;
  return { negative: m[1] === "-", whole: (m[2] ?? "").replace(/^0+(?=\d)/, "") || "0", frac: m[3] ?? "" };
}

/** Add one unit in the last place to a string of digits ("199" -> "200", "99" -> "100"). */
function incrementDigits(digits: string): string {
  const arr = digits.split("");
  let i = arr.length - 1;
  while (i >= 0) {
    if (arr[i] === "9") {
      arr[i] = "0";
      i--;
    } else {
      arr[i] = String(Number(arr[i]) + 1);
      return arr.join("");
    }
  }
  return `1${arr.join("")}`;
}

/** Round a decimal string half away from zero to `dp` places. Returns null for invalid input. */
export function roundDecimal(value: string, dp: number): string | null {
  const p = parse(value);
  if (!p) return null;
  const frac = p.frac.padEnd(dp + 1, "0");
  let digits = p.whole + frac.slice(0, dp);
  if (Number(frac[dp]) >= 5) digits = incrementDigits(digits);
  const whole = digits.slice(0, digits.length - dp).replace(/^0+(?=\d)/, "") || "0";
  const out = dp > 0 ? `${whole}.${digits.slice(digits.length - dp)}` : whole;
  return p.negative && /[1-9]/.test(out) ? `-${out}` : out;
}

/** Multiply a decimal string by 10^n by moving the decimal point. */
export function shiftDecimal(value: string, n: number): string | null {
  const p = parse(value);
  if (!p) return null;
  let whole = p.whole;
  let frac = p.frac;
  if (n >= 0) {
    frac = frac.padEnd(n, "0");
    whole = (whole + frac.slice(0, n)).replace(/^0+(?=\d)/, "");
    frac = frac.slice(n);
  } else {
    whole = whole.padStart(-n + 1, "0");
    frac = whole.slice(whole.length + n) + frac;
    whole = whole.slice(0, whole.length + n).replace(/^0+(?=\d)/, "") || "0";
  }
  const out = frac ? `${whole}.${frac}` : whole;
  return p.negative ? `-${out}` : out;
}

function group(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "0.385432" -> "38.54%". Null/invalid -> "—". */
export function formatPercent(fraction: string | null | undefined, dp = 2): string {
  if (fraction === null || fraction === undefined) return "—";
  const shifted = shiftDecimal(fraction, 2);
  const r = shifted === null ? null : roundDecimal(shifted, dp);
  return r === null ? "—" : `${r}%`;
}

/** "1.3828" -> "1.38x". */
export function formatMultiple(value: string | null | undefined, dp = 2): string {
  if (value === null || value === undefined) return "—";
  const r = roundDecimal(value, dp);
  return r === null ? "—" : `${r}x`;
}

/** Group thousands and round: "12345.678" -> "12,345.68". */
export function formatNumber(value: string | null | undefined, dp = 0): string {
  if (value === null || value === undefined) return "—";
  const r = roundDecimal(value, dp);
  if (r === null) return "—";
  const neg = r.startsWith("-");
  const [w = "0", f] = (neg ? r.slice(1) : r).split(".");
  return `${neg ? "-" : ""}${group(w)}${f ? `.${f}` : ""}`;
}

/**
 * Convert a user-entered percentage ("8", "8.5", "12.125%") to a fraction string ("0.08").
 * Returns null when invalid or outside [min, max] percent, or when more than `maxFractionDp`
 * fraction digits would result.
 */
export function percentToFraction(
  input: string,
  opts: { min?: number; max?: number; maxFractionDp?: number } = {},
): string | null {
  const s = input.trim().replace(/%$/, "").trim();
  if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return null;
  const frac = shiftDecimal(s, -2);
  if (frac === null) return null;
  const [w = "0", f = ""] = frac.split(".");
  const trimmedF = f.replace(/0+$/, "");
  if (trimmedF.length > (opts.maxFractionDp ?? 8)) return null;
  const pctWhole = Number(s.split(".")[0] || "0"); // integer part only, for range checks
  if (
    opts.max !== undefined &&
    (pctWhole > opts.max || (pctWhole === opts.max && /[1-9]/.test(s.split(".")[1] ?? "")))
  )
    return null;
  if (opts.min !== undefined && pctWhole < opts.min) return null;
  return trimmedF ? `${w}.${trimmedF}` : w;
}

/** Fraction string to a plain percentage string for editing: "0.08" -> "8". */
export function fractionToPercentInput(fraction: string | undefined | null): string {
  if (!fraction) return "";
  const s = shiftDecimal(fraction, 2);
  if (s === null) return "";
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
