// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { SetupMfa } from "@/components/auth/SetupMfa";

export const metadata: Metadata = { title: "Set up two-step verification" };

export default function SetupMfaPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Set up two-step verification</h1>
      <p className="mt-1 mb-6 text-fg-muted">
        Administrator accounts must use a second step when signing in. Choose at least one method.
      </p>
      <SetupMfa />
    </>
  );
}
