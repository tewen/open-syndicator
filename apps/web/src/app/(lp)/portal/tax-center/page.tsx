import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Tax Center" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Tax Center"
      description="Tax forms such as Schedule K-1."
      emptyTitle="No tax documents yet"
      emptyText="Tax documents will appear here when they are issued."
    />
  );
}
