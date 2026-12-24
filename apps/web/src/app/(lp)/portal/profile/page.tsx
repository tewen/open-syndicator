// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ChangePassword } from "@/components/auth/ChangePassword";
import { PageHeader } from "@/components/shell/PageHeader";
import { SignOutButton } from "@/components/shell/SignOutButton";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return (
    <>
      <PageHeader
        title="Profile"
        description="Your sign-in details. To update your contact details, ask your sponsor."
      />
      <div className="flex flex-col items-start gap-6">
        <div className="w-full">
          <ChangePassword />
        </div>
        <SignOutButton />
      </div>
    </>
  );
}
