// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { FundsPage } from "@/components/gp/Funds";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Funds" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Funds"
        description="Funds, syndications and SPVs with their classes and cap tables."
      />
      <FundsPage />
    </>
  );
}
