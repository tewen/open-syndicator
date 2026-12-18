// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { OfferingsList } from "@/components/gp/Offerings";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Offerings" };

export default function Page() {
  return (
    <>
      <PageHeader title="Offerings" description="Deals you're raising for, with interest and commitments." />
      <OfferingsList />
    </>
  );
}
