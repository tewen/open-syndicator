// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { K1Upload } from "@/components/gp/K1";
import { BackLink } from "@/components/shell/BackLink";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Upload tax forms" };

export default function Page() {
  return (
    <>
      <BackLink href="/app/documents">Documents</BackLink>
      <PageHeader title="Upload tax forms in bulk" />
      <K1Upload />
    </>
  );
}
