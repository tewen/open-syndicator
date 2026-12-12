// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { NewUpdate } from "@/components/gp/UpdateComposer";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "New update" };

export default function Page() {
  return (
    <>
      <BackLink href="/app/updates">Updates</BackLink>
      <PageHeader title="New update" />
      <NewUpdate />
    </>
  );
}
