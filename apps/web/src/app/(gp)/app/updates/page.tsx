// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { UpdatesList } from "@/components/gp/Updates";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Updates" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Updates"
        description="Email updates to investors and prospects. Sent updates also appear in the investor portal."
      />
      <UpdatesList />
    </>
  );
}
