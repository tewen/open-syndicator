// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { QueryView } from "@/components/data/QueryView";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { canPreviewSubscription, hasSubscriptionPdf, lpSubscriptionsApi, type Subscription } from "@/lib/api";
import { formatDateTime, humanize } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { SubscriptionPdfButton } from "./SubscriptionPdfButton";

const columns: Column<Subscription>[] = [
  { id: "offering", header: "Offering", primary: true, cell: (s) => s.offeringName },
  { id: "entity", header: "Investing as", cell: (s) => s.entityLegalName ?? "—" },
  { id: "amount", header: "Amount", numeric: true, cell: (s) => formatCents(s.amountCents) },
  { id: "status", header: "Status", cell: (s) => humanize(s.status) },
  { id: "signed", header: "Signed", cell: (s) => formatDateTime(s.signedAt), hideOnMobile: true },
];

/** The investor's subscriptions with their agreement PDFs. Hidden when there are none. */
export function LpSubscriptions() {
  const q = useQuery((s) => lpSubscriptionsApi.list(s), []);
  return (
    <QueryView query={q} what="Your subscriptions">
      {(d) =>
        d.items.length === 0 ? null : (
          <section aria-labelledby="subs-h" className="flex flex-col gap-3">
            <h2 id="subs-h" className="text-lg font-semibold">
              Subscriptions
            </h2>
            <ResponsiveTable
              caption="Subscriptions"
              columns={columns}
              rows={d.items}
              rowKey={(s) => s.id}
              rowActions={(s) =>
                hasSubscriptionPdf(s) ? (
                  <SubscriptionPdfButton subscription={s} audience="lp" mode="signed" />
                ) : canPreviewSubscription(s) ? (
                  <SubscriptionPdfButton subscription={s} audience="lp" mode="preview" />
                ) : null
              }
            />
          </section>
        )
      }
    </QueryView>
  );
}
