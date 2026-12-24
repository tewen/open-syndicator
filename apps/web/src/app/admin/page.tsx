// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { SuperAdmin } from "@/components/admin/SuperAdmin";
import { ProductMark } from "@/components/shell/Logo";

export const metadata: Metadata = { title: "Server admin", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <div className="mx-auto min-h-dvh w-full max-w-5xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex items-center gap-2.5">
        <ProductMark />
        <span className="text-lg font-semibold tracking-tight">Open Syndicator</span>
      </div>
      <main id="main">
        <SuperAdmin />
      </main>
    </div>
  );
}
