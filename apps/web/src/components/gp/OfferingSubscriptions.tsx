// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { QueryView } from "@/components/data/QueryView";
import { EmptyState } from "@/components/ui/EmptyState";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { SubscriptionPdfButton } from "@/components/lp/SubscriptionPdfButton";
import { hasSubscriptionPdf, subscriptionsApi, type Subscription } from "@/lib/api";
import { formatDateTime, humanize } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

const columns: Column<Subscription>[] = [
  { id: "entity", header: "Subscriber", primary: true, cell: (s) => s.entityLegalName ?? "—" },
  { id: "amount", header: "Amount", numeric: true, cell: (s) => formatCents(s.amountCents) },
  { id: "status", header: "Status", cell: (s) => humanize(s.status) },
  { id: "signed", header: "Signed", cell: (s) => formatDateTime(s.signedAt), hideOnMobile: true },
  {
    id: "countersigned",
    header: "Countersigned",
    cell: (s) => formatDateTime(s.countersignedAt),
    hideOnMobile: true,
  },
];

/** Subscriptions for one offering, with the signed agreement PDF for each. */
export function OfferingSubscriptions({ offeringId }: { offeringId: string }) {
  const q = useQuery((s) => subscriptionsApi.list({ offeringId }, s), [offeringId]);
  return (
    <QueryView query={q} what="Subscriptions">
      {(d) => (
        <ResponsiveTable
          caption="Subscriptions"
          captionVisible
          columns={columns}
          rows={d.items}
          rowKey={(s) => s.id}
          rowActions={(s) =>
            hasSubscriptionPdf(s) ? (
              <SubscriptionPdfButton subscription={s} audience="gp" mode="signed" />
            ) : null
          }
          empty={
            <EmptyState
              title="No subscriptions yet"
              description="Subscriptions appear here when investors subscribe or you invite them to."
            />
          }
        />
      )}
    </QueryView>
  );
}
