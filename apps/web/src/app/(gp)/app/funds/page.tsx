import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Funds" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Funds"
      description="Entities, cap tables and positions."
      emptyTitle="No funds yet"
      emptyText="Funds and their investor positions will appear here."
    />
  );
}
