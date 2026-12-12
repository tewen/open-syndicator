// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/PageHeader";
import { SignOutButton } from "@/components/shell/SignOutButton";
import { Card } from "@/components/ui/Card";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return (
    <>
      <PageHeader
        title="Profile"
        description="Your contact details, investing entities and security settings."
      />
      <Card title="Account">
        <p className="mb-4 text-fg-muted">Profile management is coming soon.</p>
        <SignOutButton />
      </Card>
    </>
  );
}
