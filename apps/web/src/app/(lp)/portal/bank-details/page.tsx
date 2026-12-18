// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LpBankDetails } from "@/components/lp/LpBankDetails";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Bank details" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Bank details"
        description="Confirm where to send each distribution paid by direct deposit."
      />
      <LpBankDetails />
    </>
  );
}
