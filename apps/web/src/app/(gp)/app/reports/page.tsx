// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ReportsPage } from "@/components/gp/Reports";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Reports" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Reports"
        description="Export cap tables, commitments, transactions, investor lists and tax packages."
      />
      <ReportsPage />
    </>
  );
}
