// SPDX-License-Identifier: AGPL-3.0-only
import type { IconName } from "./icons";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Shorter label for the mobile tab bar. */
  shortLabel?: string;
  /** Shown in the mobile bottom tab bar (others go in the "More" sheet). */
  primary?: boolean;
}

export const GP_NAV: readonly NavItem[] = [
  { href: "/app", label: "Dashboard", icon: "dashboard", primary: true },
  { href: "/app/investors", label: "Investors", icon: "investors", primary: true },
  { href: "/app/offerings", label: "Offerings", icon: "offerings", primary: true },
  { href: "/app/funds", label: "Funds", icon: "funds" },
  {
    href: "/app/capital-calls",
    label: "Capital Calls",
    shortLabel: "Calls",
    icon: "capitalCalls",
    primary: true,
  },
  { href: "/app/distributions", label: "Distributions", icon: "distributions" },
  { href: "/app/documents", label: "Documents", icon: "documents" },
  { href: "/app/updates", label: "Updates", icon: "updates" },
  { href: "/app/reports", label: "Reports", icon: "reports" },
  { href: "/app/settings", label: "Settings", icon: "settings" },
];

export const LP_NAV: readonly NavItem[] = [
  { href: "/portal", label: "Home", icon: "home", primary: true },
  { href: "/portal/investments", label: "Investments", icon: "investments", primary: true },
  { href: "/portal/documents", label: "Documents", icon: "documents", primary: true },
  { href: "/portal/tax-center", label: "Tax Center", icon: "tax", primary: true },
  { href: "/portal/updates", label: "Updates", icon: "updates" },
  { href: "/portal/bank-details", label: "Bank details", icon: "distributions" },
  { href: "/portal/profile", label: "Profile", icon: "profile", primary: true },
];

/** Exact match for section roots, prefix match for everything else. */
export function isActive(pathname: string, href: string): boolean {
  if (href === "/app" || href === "/portal") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}
