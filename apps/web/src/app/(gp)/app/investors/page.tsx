import type { Metadata } from "next";
import { InvestorsList } from "@/components/investors/InvestorsList";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Investors" };

export default function InvestorsPage() {
  return (
    <>
      <PageHeader
        title="Investors"
        description="Everyone in your investor CRM: leads, prospects and investors."
      />
      <InvestorsList />
    </>
  );
}
