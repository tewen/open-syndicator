// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ChangePassword } from "@/components/auth/ChangePassword";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Your account" };

export default function Page() {
  return (
    <>
      <PageHeader title="Your account" description="Your sign-in details, across every organization." />
      <ChangePassword />
    </>
  );
}
