// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { K1Review } from "@/components/gp/K1";
import { BackLink } from "@/components/shell/BackLink";

export const metadata: Metadata = { title: "Review tax forms" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/app/documents">Documents</BackLink>
      <K1Review id={id} />
    </>
  );
}
