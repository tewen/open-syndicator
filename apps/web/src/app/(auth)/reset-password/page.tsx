// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/ResetPasswordForm";

export const metadata: Metadata = { title: "Choose a password" };

export default function Page() {
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">Choose a password</h1>
      <ResetPasswordForm />
    </>
  );
}
