// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Settings" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Settings"
      description="Organization, team, branding and security."
      emptyTitle="Settings are coming soon"
      emptyText="Organization settings will be managed here."
    />
  );
}
