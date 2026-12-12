// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { DistributionDetail } from "@/components/gp/DistributionDetail";
import { BackLink } from "@/components/shell/BackLink";

export const metadata: Metadata = { title: "Distribution" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/app/distributions">All distributions</BackLink>
      <DistributionDetail id={id} />
    </>
  );
}
