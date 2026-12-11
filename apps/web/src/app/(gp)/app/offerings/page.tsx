import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Offerings" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Offerings"
      description="Raise capital for new deals."
      emptyTitle="No offerings yet"
      emptyText="Offerings you create will appear here."
    />
  );
}
