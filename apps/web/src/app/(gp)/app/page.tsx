// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/PageHeader";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatTile } from "@/components/ui/StatTile";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <>
      <PageHeader
        title="Dashboard"
        description="An overview of your offerings, investors and capital activity."
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Capital raised" value="—" sublabel="Available once offerings are set up" />
        <StatTile label="Active investors" value="—" sublabel="Investors with a funded position" />
        <StatTile label="Open capital calls" value="—" sublabel="Awaiting investor funding" />
        <StatTile label="Distributions this year" value="—" sublabel="Paid to investors" />
      </div>
      <Card title="Recent activity" className="mt-6">
        <EmptyState
          headingLevel={3}
          title="No activity yet"
          description="Activity across your organization will appear here."
          className="border-0"
        />
      </Card>
    </>
  );
}
