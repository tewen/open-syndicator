// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { FundDetail } from "@/components/gp/Funds";
import { BackLink } from "@/components/shell/BackLink";

export const metadata: Metadata = { title: "Fund" };

export default async function Page({ params }: { params: Promise<{ fundId: string }> }) {
  const { fundId } = await params;
  return (
    <>
      <BackLink href="/app/funds">All funds</BackLink>
      <FundDetail fundId={fundId} />
    </>
  );
}
