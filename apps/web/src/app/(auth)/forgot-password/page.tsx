// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";

export const metadata: Metadata = { title: "Forgot password" };

export default function Page() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Forgot your password?</h1>
      <p className="mt-1 mb-6 text-fg-muted">Enter your email address and we&apos;ll send you a link.</p>
      <ForgotPasswordForm />
    </>
  );
}
