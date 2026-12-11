import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Updates" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Updates"
      description="Share news and reports with investors."
      emptyTitle="No updates yet"
      emptyText="Investor updates you publish will appear here."
    />
  );
}
