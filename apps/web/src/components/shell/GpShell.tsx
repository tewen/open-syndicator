// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { BottomSheet } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/lib/cx";
import { BrandScope, useSession } from "@/lib/session";
import { Icon } from "./icons";
import { Logo } from "./Logo";
import { GP_NAV, isActive } from "./nav";
import { SidebarLink, TabBarLink } from "./NavLink";
import { OrgSwitcher } from "./OrgSwitcher";
import { SessionStatus } from "./SessionStatus";
import { SkipLink } from "./SkipLink";
import { UserMenu } from "./UserMenu";

const primaryItems = GP_NAV.filter((i) => i.primary);
const moreItems = GP_NAV.filter((i) => !i.primary);

function MoreSheet() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname() ?? "";
  const { me, signOut } = useSession();
  const moreActive = moreItems.some((i) => isActive(pathname, i.href));

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={cx(
          "flex min-h-tap min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 pt-1 text-[0.6875rem] leading-tight",
          moreActive ? "font-semibold text-brand-text" : "text-fg-muted",
        )}
      >
        <Icon name="more" />
        <span>More</span>
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title="More">
        <nav aria-label="More sections">
          <ul className="-mx-2 flex flex-col">
            {moreItems.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex min-h-12 items-center gap-3 rounded-lg px-3 text-base no-underline",
                      active ? "bg-brand-soft font-semibold text-brand-text" : "text-fg hover:bg-surface-2",
                    )}
                  >
                    <Icon name={item.icon} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="mt-3 border-t border-border pt-3">
          {me ? (
            <p className="mb-1 truncate px-1 text-sm text-fg-muted">Signed in as {me.user.email}</p>
          ) : null}
          <Link
            href="/app/account"
            onClick={() => setOpen(false)}
            className="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-3 text-base text-fg no-underline hover:bg-surface-2"
          >
            <Icon name="profile" />
            Your account
          </Link>
          <button
            type="button"
            onClick={() => void signOut()}
            className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-3 text-base text-fg hover:bg-surface-2"
          >
            <Icon name="signOut" />
            Sign out
          </button>
        </div>
      </BottomSheet>
    </>
  );
}

/** GP admin layout: sidebar at >=768px; top bar + bottom tab bar + "More" sheet below. */
export function GpShell({ children }: { children: ReactNode }) {
  const { branding, status, me } = useSession();
  const multiOrg = (me?.memberships.length ?? 0) > 1;

  return (
    <BrandScope className="min-h-dvh">
      <SkipLink />

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-border bg-surface md:flex">
        <div className="flex h-16 shrink-0 items-center px-4">
          <Link href="/app" className="min-w-0 no-underline" aria-label={`${branding.name} dashboard`}>
            <Logo branding={branding} />
          </Link>
        </div>
        <div className="px-3 pb-3">
          {status === "loading" ? <Skeleton className="h-11 w-full" /> : <OrgSwitcher />}
        </div>
        <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3">
          <ul className="flex flex-col gap-0.5">
            {GP_NAV.map((item) => (
              <li key={item.href}>
                <SidebarLink item={item} />
              </li>
            ))}
          </ul>
        </nav>
        <div className="border-t border-border p-3">
          {status === "loading" ? (
            <Skeleton className="h-11 w-full" />
          ) : (
            <UserMenu align="start" profileHref="/app/account" />
          )}
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur md:hidden">
        <Link href="/app" className="min-w-0 shrink-0 no-underline" aria-label={`${branding.name} dashboard`}>
          <Logo branding={branding} markOnly={multiOrg} />
        </Link>
        <OrgSwitcher compact className="min-w-0 flex-1" />
      </header>

      <div className="md:pl-64">
        <main
          id="main"
          tabIndex={-1}
          className="pb-tabbar mx-auto w-full max-w-7xl px-4 pt-6 outline-none sm:px-6 md:pb-10 lg:px-8"
        >
          <SessionStatus />
          {children}
        </main>
      </div>

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Main"
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 backdrop-blur md:hidden"
      >
        <ul className="flex h-tabbar items-stretch px-1">
          {primaryItems.map((item) => (
            <li key={item.href} className="flex min-w-0 flex-1">
              <TabBarLink item={item} />
            </li>
          ))}
          <li className="flex min-w-0 flex-1">
            <MoreSheet />
          </li>
        </ul>
      </nav>
    </BrandScope>
  );
}
