// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 mb-6 text-fg-muted">Use the email address your organization invited.</p>
      <LoginForm />
    </>
  );
}
