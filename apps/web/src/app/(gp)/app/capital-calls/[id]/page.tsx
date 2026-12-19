// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { BackLink } from "@/components/shell/BackLink";
import { CapitalCallDetail } from "@/components/gp/CapitalCallDetail";

export const metadata: Metadata = { title: "Capital call" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/app/capital-calls">All capital calls</BackLink>
      <CapitalCallDetail id={id} />
    </>
  );
}
