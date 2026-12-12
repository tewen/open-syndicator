// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ActionMenu } from "@/components/ui/ActionMenu";
import { useSession } from "@/lib/session";
import { Icon } from "./icons";

export function UserMenu({ profileHref, align = "end" }: { profileHref?: string; align?: "start" | "end" }) {
  const { me, signOut } = useSession();
  const name = me?.user.displayName || me?.user.email || "Account";
  return (
    <ActionMenu
      label="Account"
      align={align}
      triggerClassName="max-w-full px-2"
      trigger={
        <>
          <span
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-sm font-semibold text-fg"
            aria-hidden="true"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0 truncate text-sm font-medium text-fg">
            <span className="sr-only">Account: </span>
            {name}
          </span>
          <Icon name="chevronDown" className="size-4" />
        </>
      }
      items={[
        ...(profileHref ? [{ id: "profile", label: "Profile", href: profileHref }] : []),
        { id: "signout", label: "Sign out", onSelect: () => void signOut() },
      ]}
    />
  );
}
