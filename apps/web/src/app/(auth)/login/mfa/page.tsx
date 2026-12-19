// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { MfaForm } from "@/components/auth/MfaForm";

export const metadata: Metadata = { title: "Verify it's you" };

export default function MfaPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Verify it&apos;s you</h1>
      <p className="mt-1 mb-6 text-fg-muted">Your account uses two-step verification.</p>
      <MfaForm />
      <p className="mt-6 text-center text-sm">
        <Link href="/login" className="inline-flex min-h-tap items-center">
          Sign in with a different account
        </Link>
      </p>
    </>
  );
}
