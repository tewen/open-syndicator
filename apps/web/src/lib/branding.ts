// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Tenant branding is limited to tokens: a primary color and a logo URL. Values are validated and
 * applied as CSS custom properties via an inline `style` object. Tenant CSS or JS is never
 * injected, and anything that fails validation falls back to the defaults.
 */
import type { CSSProperties } from "react";
import type { BrandingJSON } from "./api";

export interface Branding {
  /** 6-digit hex color, e.g. "#1d5b85". */
  primaryColor: string;
  /** https:// URL or same-origin absolute path, or null for the text wordmark. */
  logoUrl: string | null;
  /** Organization name used as the logo's alt text / wordmark. */
  name: string;
}

export const DEFAULT_BRANDING: Branding = {
  primaryColor: "#1d5b85",
  logoUrl: null,
  name: "Open Syndicator",
};

const HEX_RE = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string" || !HEX_RE.test(value.trim())) return null;
  let hex = value.trim().slice(1).toLowerCase();
  if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
  return `#${hex}`;
}

export function sanitizeLogoUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    const url = new URL(v);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function resolveBranding(input: BrandingJSON | null | undefined, name?: string): Branding {
  return {
    primaryColor: normalizeHex(input?.primaryColor) ?? DEFAULT_BRANDING.primaryColor,
    logoUrl: sanitizeLogoUrl(input?.logoUrl),
    name: name ?? DEFAULT_BRANDING.name,
  };
}

function channel(hex: string, i: number): number {
  const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Pick white or near-black text for the brand color, whichever contrasts more. */
export function onBrandColor(primary: string): string {
  return contrastRatio(primary, "#ffffff") >= contrastRatio(primary, "#111827") ? "#ffffff" : "#111827";
}

function mixHex(hex: string, target: number, amount: number): string {
  const out = [0, 1, 2].map((i) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    return Math.round(c + (target - c) * amount)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${out.join("")}`;
}

/** Darken (toward black) or lighten (toward white) until the color reaches `min` contrast on `bg`. */
export function ensureContrast(color: string, bg: string, min = 4.5): string {
  const target = relativeLuminance(bg) > 0.5 ? 0 : 255;
  for (let step = 0; step <= 20; step++) {
    const candidate = mixHex(color, target, step / 20);
    if (contrastRatio(candidate, bg) >= min) return candidate;
  }
  return target === 0 ? "#000000" : "#ffffff";
}

/** Surface colors the brand text must be legible on (matches --os-surface-2 in globals.css). */
const LIGHT_SURFACE = "#eef1f4";
const DARK_SURFACE = "#1b242e";

/**
 * CSS custom properties for a Branding object. Spread into a wrapper element's `style`.
 * Only these brand properties are tenant-controlled; apply together with `data-branded`.
 */
export function brandingStyle(branding: Branding): CSSProperties {
  const primary = normalizeHex(branding.primaryColor) ?? DEFAULT_BRANDING.primaryColor;
  return {
    "--os-brand": primary,
    "--os-brand-strong": `color-mix(in oklab, ${primary} 82%, black)`,
    "--os-on-brand": onBrandColor(primary),
    "--os-brand-text-on-light": ensureContrast(primary, LIGHT_SURFACE),
    "--os-brand-text-on-dark": ensureContrast(primary, DARK_SURFACE),
  } as CSSProperties;
}
