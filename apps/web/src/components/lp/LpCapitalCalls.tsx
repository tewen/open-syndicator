// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ErrorPanel } from "@/components/data/QueryView";
import { CHECK_FIELDS, WIRE_FIELDS } from "@/components/payments/fundingFields";
import { StatusPill } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { lpApi, type LpCapitalCall } from "@/lib/api";
import { formatDate, humanize, todayIso } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

function Details({
  title,
  values,
  fields,
}: {
  title: string;
  values: Record<string, string>;
  fields: ReadonlyArray<{ key: string; label: string }>;
}) {
  const known = new Set(fields.map((f) => f.key));
  // Instructions set through the API can have other fields; show those too rather than drop them.
  const extra = Object.keys(values)
    .filter((k) => !known.has(k))
    .map((k) => ({ key: k, label: humanize(k) }));
  return (
    <div>
      <h4 className="mb-1 font-medium">{title}</h4>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
        {[...fields, ...extra]
          .filter((f) => values[f.key])
          .map((f) => (
            <div key={f.key} className="contents">
              <dt className="text-sm text-fg-muted">{f.label}</dt>
              <dd className="mb-1 break-words whitespace-pre-line select-all sm:mb-0">{values[f.key]}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

function CallCard({ call }: { call: LpCapitalCall }) {
  const paid = call.outstandingCents === "0";
  const overdue = !paid && call.dueDate < todayIso();
  const how = call.paymentInstructions;
  return (
    <Card
      headingLevel={3}
      title={
        paid
          ? `${call.fundName}: paid in full`
          : `${call.fundName}: ${formatCents(call.outstandingCents)} due ${formatDate(call.dueDate)}`
      }
      description={call.entityName}
      actions={
        <StatusPill tone={paid ? "success" : overdue ? "danger" : "warning"}>
          {paid ? "Paid" : overdue ? "Overdue" : "Due"}
        </StatusPill>
      }
    >
      <div className="flex flex-col gap-4">
        {paid || call.paidCents !== "0" ? (
          <p className="text-fg-muted">
            {formatCents(call.paidCents)} of {formatCents(call.amountCents)} received.
          </p>
        ) : null}
        {how?.wire ? <Details title="Pay by wire" values={how.wire} fields={WIRE_FIELDS} /> : null}
        {how?.check ? <Details title="Pay by check" values={how.check} fields={CHECK_FIELDS} /> : null}
        {how?.achEnabled ? <p>ACH is also accepted. Contact your sponsor to arrange it.</p> : null}
        {paid ? null : how ? (
          <p className="text-sm text-fg-muted">
            Before you send money, confirm these details by phone using a number you already have.
          </p>
        ) : (
          <p className="text-fg-muted">
            Your sponsor hasn&apos;t posted payment instructions here. Contact them to find out how to pay.
          </p>
        )}
      </div>
    </Card>
  );
}

/** Active capital calls: what's due, when, and how to pay. Hidden when there are none. */
export function LpCapitalCalls() {
  const q = useQuery((s) => lpApi.capitalCalls(s), []);
  if (q.status === "error" && !q.data)
    return <ErrorPanel what="Capital calls" message={q.error} onRetry={q.reload} />;
  if (!q.data?.items.length) return null;
  return (
    <section aria-labelledby="calls-h" className="flex flex-col gap-3">
      <h2 id="calls-h" className="text-lg font-semibold">
        Capital calls
      </h2>
      {q.data.items.map((c) => (
        <CallCard key={c.id} call={c} />
      ))}
    </section>
  );
}
