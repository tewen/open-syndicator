// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/lib/cx";
import { Icon } from "./icons";
import { isActive, type NavItem } from "./nav";

export function SidebarLink({ item }: { item: NavItem }) {
  const pathname = usePathname() ?? "";
  const active = isActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "flex min-h-tap items-center gap-3 rounded-lg px-3 text-[0.9375rem] no-underline",
        active
          ? "bg-brand-soft font-semibold text-brand-text"
          : "text-fg-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      <Icon name={item.icon} />
      {item.label}
    </Link>
  );
}

export function TabBarLink({ item }: { item: NavItem }) {
  const pathname = usePathname() ?? "";
  const active = isActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "flex min-h-tap min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 pt-1 text-[0.6875rem] leading-tight no-underline",
        active ? "font-semibold text-brand-text" : "text-fg-muted",
      )}
    >
      <Icon name={item.icon} className={active ? "text-brand-text" : undefined} />
      <span className="max-w-full truncate">
        {item.shortLabel ? (
          <>
            <span aria-hidden="true">{item.shortLabel}</span>
            <span className="sr-only">{item.label}</span>
          </>
        ) : (
          item.label
        )}
      </span>
    </Link>
  );
}

export function TopNavLink({ item }: { item: NavItem }) {
  const pathname = usePathname() ?? "";
  const active = isActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "inline-flex min-h-tap items-center rounded-lg px-3 text-[0.9375rem] no-underline",
        active
          ? "bg-brand-soft font-semibold text-brand-text"
          : "text-fg-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      {item.label}
    </Link>
  );
}
