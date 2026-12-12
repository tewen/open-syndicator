// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LpInvestments } from "@/components/lp/LpInvestments";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Investments" };

export default function Page() {
  return (
    <>
      <PageHeader title="Investments" description="Your positions, their value and every transaction." />
      <LpInvestments />
    </>
  );
}
