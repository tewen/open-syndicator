// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LpTaxCenter } from "@/components/lp/LpDocuments";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Tax Center" };

export default function Page() {
  return (
    <>
      <PageHeader title="Tax Center" description="Tax forms such as Schedule K-1, grouped by tax year." />
      <LpTaxCenter />
    </>
  );
}
