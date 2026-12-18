// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { EditOffering } from "@/components/gp/Offerings";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Edit offering" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href={`/app/offerings/${id}`}>Offering</BackLink>
      <PageHeader title="Edit offering" />
      <EditOffering id={id} />
    </>
  );
}
