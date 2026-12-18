// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { InvestorsList } from "@/components/investors/InvestorsList";
import { PageHeader } from "@/components/shell/PageHeader";
import { ButtonLink } from "@/components/ui/Button";

export const metadata: Metadata = { title: "Investors" };

export default function InvestorsPage() {
  return (
    <>
      <PageHeader
        title="Investors"
        description="Everyone in your investor CRM: leads, prospects and investors."
        actions={
          <ButtonLink href="/app/investors/import" variant="secondary">
            Import from CSV
          </ButtonLink>
        }
      />
      <InvestorsList />
    </>
  );
}
