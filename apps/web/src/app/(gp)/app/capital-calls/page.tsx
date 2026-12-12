// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { CapitalCallsPage } from "@/components/gp/CapitalCalls";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Capital Calls" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Capital Calls"
        description="Request committed capital from investors and track funding."
      />
      <CapitalCallsPage />
    </>
  );
}
