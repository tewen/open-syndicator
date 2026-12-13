// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { DashboardPage } from "@/components/gp/Dashboard";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Dashboard" };

export default function Page() {
  return (
    <>
      <PageHeader title="Dashboard" description="What needs your attention, and where your funds stand." />
      <DashboardPage />
    </>
  );
}
