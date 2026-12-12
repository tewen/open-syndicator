// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { BrandScope, useSession } from "@/lib/session";
import { Logo } from "./Logo";
import { LP_NAV } from "./nav";
import { TabBarLink, TopNavLink } from "./NavLink";
import { OrgSwitcher } from "./OrgSwitcher";
import { SessionStatus } from "./SessionStatus";
import { SkipLink } from "./SkipLink";
import { UserMenu } from "./UserMenu";

/** LP portal layout: top navigation at >=1024px; bottom tab bar below. */
export function LpShell({ children }: { children: ReactNode }) {
  const { branding, status, me } = useSession();
  const multiOrg = (me?.memberships.length ?? 0) > 1;

  return (
    <BrandScope className="min-h-dvh">
      <SkipLink />
      <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6 md:h-16">
          <Link href="/portal" className="min-w-0 no-underline">
            <Logo branding={branding} markOnly={multiOrg} className="lg:hidden" />
            <Logo branding={branding} className="hidden lg:inline-flex" />
            <span className="sr-only">: portal home</span>
          </Link>
          <nav aria-label="Main" className="hidden flex-1 lg:block">
            <ul className="flex items-center gap-1">
              {LP_NAV.map((item) => (
                <li key={item.href}>
                  <TopNavLink item={item} />
                </li>
              ))}
            </ul>
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <OrgSwitcher compact className="max-w-52 min-w-0" />
            <div className="hidden md:block">
              {status === "ready" ? <UserMenu profileHref="/portal/profile" /> : null}
            </div>
          </div>
        </div>
      </header>

      <main
        id="main"
        tabIndex={-1}
        className="pb-tabbar mx-auto w-full max-w-6xl px-4 pt-6 outline-none sm:px-6 lg:pb-10"
      >
        <SessionStatus />
        {children}
      </main>

      <nav
        aria-label="Main"
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 backdrop-blur lg:hidden"
      >
        <ul className="flex h-tabbar items-stretch px-1">
          {LP_NAV.filter((i) => i.primary).map((item) => (
            <li key={item.href} className="flex min-w-0 flex-1">
              <TabBarLink item={item} />
            </li>
          ))}
        </ul>
      </nav>
    </BrandScope>
  );
}
