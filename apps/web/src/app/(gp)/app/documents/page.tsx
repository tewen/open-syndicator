import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Documents" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Documents"
      description="Subscription documents, reports, notices and tax forms."
      emptyTitle="No documents yet"
      emptyText="Documents you upload or generate will appear here."
    />
  );
}
