// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { WaterfallEditor } from "@/components/gp/WaterfallEditor";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "New waterfall plan" };

export default async function Page({ params }: { params: Promise<{ fundId: string }> }) {
  const { fundId } = await params;
  return (
    <>
      <BackLink href={`/app/distributions?fund=${fundId}`}>Distributions</BackLink>
      <PageHeader
        title="New waterfall plan"
        description="Set the order of tiers and how each one splits cash between investors and the sponsor."
      />
      <WaterfallEditor fundId={fundId} />
    </>
  );
}
