import type { Metadata } from "next";
import { DistributionsPage } from "@/components/gp/Distributions";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Distributions" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Distributions"
        description="Waterfall plans, distribution runs, approvals and payments."
      />
      <DistributionsPage />
    </>
  );
}
