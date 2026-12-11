import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Documents" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Documents"
      description="Statements, notices and agreements shared with you."
      emptyTitle="No documents yet"
      emptyText="Documents shared with you will appear here."
    />
  );
}
