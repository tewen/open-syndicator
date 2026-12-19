// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { UpdateDetail } from "@/components/gp/UpdateComposer";
import { BackLink } from "@/components/shell/BackLink";

export const metadata: Metadata = { title: "Update" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <BackLink href="/app/updates">Updates</BackLink>
      <UpdateDetail id={id} />
    </>
  );
}
