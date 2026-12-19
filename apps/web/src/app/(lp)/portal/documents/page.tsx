// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LpDocuments } from "@/components/lp/LpDocuments";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Documents" };

export default function Page() {
  return (
    <>
      <PageHeader title="Documents" description="Statements, notices and agreements shared with you." />
      <LpDocuments />
    </>
  );
}
