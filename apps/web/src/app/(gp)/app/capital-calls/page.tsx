import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Capital Calls" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Capital Calls"
      description="Request committed capital from investors."
      emptyTitle="No capital calls yet"
      emptyText="Capital calls you issue will appear here with funding status."
    />
  );
}
