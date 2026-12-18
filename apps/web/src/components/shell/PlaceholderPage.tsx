// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "./PageHeader";

/** Placeholder for sections that are not built yet. */
export function PlaceholderPage({
  title,
  description,
  emptyTitle,
  emptyText,
}: {
  title: string;
  description?: ReactNode;
  emptyTitle: string;
  emptyText: string;
}) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <EmptyState title={emptyTitle} description={emptyText} />
    </>
  );
}
