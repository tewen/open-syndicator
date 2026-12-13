// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { SettingsPage } from "@/components/gp/Settings";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Settings" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Your organization, branding, team, safeguards and bank file details."
      />
      <SettingsPage />
    </>
  );
}
