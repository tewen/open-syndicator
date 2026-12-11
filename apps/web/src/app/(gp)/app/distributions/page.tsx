import type { Metadata } from "next";
import { PlaceholderPage } from "@/components/shell/PlaceholderPage";

export const metadata: Metadata = { title: "Distributions" };

export default function Page() {
  return (
    <PlaceholderPage
      title="Distributions"
      description="Calculate and pay investor distributions."
      emptyTitle="No distributions yet"
      emptyText="Distributions you prepare will appear here for review and approval."
    />
  );
}
