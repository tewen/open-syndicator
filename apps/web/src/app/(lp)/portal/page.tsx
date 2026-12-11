import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/PageHeader";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatTile } from "@/components/ui/StatTile";

export const metadata: Metadata = { title: "Home" };

export default function PortalHomePage() {
  return (
    <>
      <PageHeader title="Home" description="A summary of your investments." />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Total invested" value="—" />
        <StatTile label="Distributions received" value="—" />
        <StatTile label="Active investments" value="—" />
      </div>
      <Card title="Latest updates" className="mt-6">
        <EmptyState
          headingLevel={3}
          title="Nothing new"
          description="Updates from your sponsors will appear here."
          className="border-0"
        />
      </Card>
    </>
  );
}
