import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Investments" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Investments"
      description="Your positions and their performance."
      emptyTitle="No investments yet"
      emptyText="Investments you hold will appear here."
    />
  );
}
