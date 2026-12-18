// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { ImportPage } from "@/components/gp/ImportWizard";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Import from CSV" };

export default function Page() {
  return (
    <>
      <BackLink href="/app/investors">Investors</BackLink>
      <PageHeader
        title="Import from CSV"
        description="Bring in contacts, positions or ledger history. Every import is checked first and can be rolled back."
      />
      <ImportPage />
    </>
  );
}
