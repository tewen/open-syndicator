// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { DocumentsPage } from "@/components/gp/Documents";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Documents" };

export default function Page() {
  return (
    <>
      <PageHeader title="Documents" description="Upload, review and publish documents for investors." />
      <DocumentsPage />
    </>
  );
}
