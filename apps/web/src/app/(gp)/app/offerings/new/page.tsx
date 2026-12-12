// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { OfferingForm } from "@/components/gp/Offerings";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "New offering" };

export default function Page() {
  return (
    <>
      <BackLink href="/app/offerings">Offerings</BackLink>
      <PageHeader title="New offering" />
      <OfferingForm />
    </>
  );
}
