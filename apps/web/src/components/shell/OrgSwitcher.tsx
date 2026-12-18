// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { useToast } from "@/components/ui/Toast";
import { errorMessage, isApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { useSession } from "@/lib/session";
import { Icon } from "./icons";

/** Organization switcher. Renders only the current org name when the user has one membership. */
export function OrgSwitcher({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { me, activeMembership, switchOrganization } = useSession();
  const toast = useToast();
  const [switching, setSwitching] = useState(false);

  if (!me || !activeMembership) return null;
  if (me.memberships.length < 2) {
    return compact ? null : (
      <p className={cx("truncate px-3 text-sm text-fg-muted", className)}>
        {activeMembership.organizationName}
      </p>
    );
  }

  return (
    <div className={className}>
      <ActionMenu
        label="Switch organization"
        align="start"
        triggerClassName={cx(
          "w-full justify-between border border-border bg-surface text-left text-fg",
          compact ? "px-2.5" : "px-3",
        )}
        trigger={
          <>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              <span className="sr-only">Organization: </span>
              {switching ? "Switching…" : activeMembership.organizationName}
            </span>
            <Icon name="chevronDown" className="size-4 text-fg-muted" />
          </>
        }
        items={me.memberships.map((m) => ({
          id: m.organizationId,
          label: m.organizationName,
          checked: m.organizationId === activeMembership.organizationId,
          onSelect: () => {
            if (m.organizationId === activeMembership.organizationId) return;
            setSwitching(true);
            switchOrganization(m.organizationId).catch((err: unknown) => {
              setSwitching(false);
              if (!(isApiError(err) && err.redirecting)) {
                toast.show({
                  title: "Could not switch organization",
                  description: errorMessage(err),
                  tone: "danger",
                });
              }
            });
          },
        }))}
      />
    </div>
  );
}
