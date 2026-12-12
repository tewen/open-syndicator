// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { LpUpdatesList } from "@/components/lp/LpUpdates";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Updates" };

export default function Page() {
  return (
    <>
      <PageHeader title="Updates" description="News and reports from your sponsors." />
      <LpUpdatesList />
    </>
  );
}
