// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { OfferingDetail } from "@/components/gp/Offerings";
import { BackLink } from "@/components/shell/BackLink";

export const metadata: Metadata = { title: "Offering" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/app/offerings">Offerings</BackLink>
      <OfferingDetail id={id} />
    </>
  );
}
