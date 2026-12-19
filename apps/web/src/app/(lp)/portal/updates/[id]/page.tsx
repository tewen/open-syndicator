// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { BackLink } from "@/components/shell/BackLink";
import { LpUpdateDetail } from "@/components/lp/LpUpdates";

export const metadata: Metadata = { title: "Update" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/portal/updates">All updates</BackLink>
      <LpUpdateDetail id={id} />
    </>
  );
}
