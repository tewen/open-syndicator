// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { ActionMenu, type ActionMenuItem } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { StatTile } from "@/components/ui/StatTile";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import {
  capitalCallsApi,
  type CapitalCall,
  type CapitalCallLine,
  type CapitalCallPayment,
  type PaymentMethod,
} from "@/lib/api";
import { formatPercent } from "@/lib/decimal";
import { formatDate, humanize, todayIso } from "@/lib/format";
import { compareCents, formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import { PaymentReturnDialog, returnLabel } from "./PaymentReturnDialog";
import { StatusFor } from "./status";

type Dialog =
  | { kind: "activate" }
  | { kind: "remind" }
  | { kind: "close" }
  | { kind: "delete" }
  | { kind: "edit"; line: CapitalCallLine }
  | { kind: "pay"; line: CapitalCallLine }
  | { kind: "return"; payment: CapitalCallPayment }
  | null;

function remaining(l: CapitalCallLine): string {
  return (BigInt(l.amountCents) - BigInt(l.paidCents)).toString();
}

function EditLineDialog({
  call,
  line,
  onDone,
  onClose,
}: {
  call: CapitalCall;
  line: CapitalCallLine;
  onDone: (c: CapitalCall) => void;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState<string | null>(line.amountCents);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Edit amount for ${line.legalName}`}
      description="Changes are recorded in the audit log with your reason. The amount can't exceed the investor's unfunded commitment."
      confirmLabel="Save amount"
      validate={() => {
        const e: Record<string, string> = {};
        if (amount === null || amount === "") e.amount = "Enter an amount.";
        if (!reason.trim()) e.reason = "Explain why the amount changed.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () =>
        onDone(
          (await capitalCallsApi.editLine(call.id, line.id, { amountCents: amount!, reason: reason.trim() }))
            .capitalCall,
        )
      }
    >
      <MoneyInput
        label="Amount due"
        valueCents={amount ?? undefined}
        onChangeCents={setAmount}
        error={errors.amount}
      />
      <Textarea
        label="Reason for the change"
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={errors.reason}
        maxLength={500}
      />
    </ConfirmDialog>
  );
}

function PaymentDialog({
  call,
  line,
  onDone,
  onClose,
}: {
  call: CapitalCall;
  line: CapitalCallLine;
  onDone: (c: CapitalCall) => void;
  onClose: () => void;
}) {
  const due = remaining(line);
  const [amount, setAmount] = useState<string | null>(due);
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState<PaymentMethod>("wire");
  const [reference, setReference] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Record payment from ${line.legalName}`}
      description={`Outstanding: ${formatCents(due)}`}
      confirmLabel="Record payment"
      validate={() => {
        const e: Record<string, string> = {};
        if (!amount || amount === "0") e.amount = "Enter the amount received.";
        else if (compareCents(amount, due) > 0) e.amount = `The payment can't exceed ${formatCents(due)}.`;
        if (!date) e.date = "Enter the date received.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () =>
        onDone(
          (
            await capitalCallsApi.recordPayment(call.id, line.id, {
              amountCents: amount!,
              date,
              method,
              ...(reference.trim() ? { reference: reference.trim() } : {}),
            })
          ).capitalCall,
        )
      }
    >
      <MoneyInput
        label="Amount received"
        valueCents={amount ?? undefined}
        onChangeCents={setAmount}
        error={errors.amount}
      />
      <Input
        label="Date received"
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
        error={errors.date}
      />
      <Select
        label="Method"
        value={method}
        onChange={(e) => setMethod(e.target.value as PaymentMethod)}
        options={[
          { value: "wire", label: "Wire" },
          { value: "ach", label: "ACH" },
          { value: "check", label: "Check" },
          { value: "manual", label: "Other" },
        ]}
      />
      <Input
        label="Reference"
        optional
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        maxLength={100}
        hint="Wire confirmation or check number."
      />
    </ConfirmDialog>
  );
}

export function CapitalCallDetail({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const query = useQuery((s) => capitalCallsApi.get(id, s).then((r) => r.capitalCall), [id]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notify, setNotify] = useState(true);
  const close = () => setDialog(null);

  return (
    <QueryView query={query} what="This capital call">
      {(call) => {
        const outstanding = (BigInt(call.totalCents) - BigInt(call.paidCents)).toString();
        const lineColumns: Column<CapitalCallLine>[] = [
          { id: "investor", header: "Investor", primary: true, cell: (l) => l.legalName },
          { id: "status", header: "Status", cell: (l) => <StatusFor status={l.status} /> },
          { id: "amount", header: "Amount due", numeric: true, cell: (l) => formatCents(l.amountCents) },
          { id: "paid", header: "Received", numeric: true, cell: (l) => formatCents(l.paidCents) },
        ];
        const payer = (x: CapitalCallPayment) => call.lines.find((l) => l.id === x.lineId)?.legalName ?? "—";
        const paymentColumns: Column<CapitalCallPayment>[] = [
          { id: "investor", header: "Investor", primary: true, cell: payer },
          { id: "date", header: "Received", cell: (x) => formatDate(x.receivedOn) },
          {
            id: "method",
            header: "Method",
            cell: (x) => (x.method === "ach" ? "ACH" : humanize(x.method)),
          },
          {
            id: "status",
            header: "Status",
            cell: (x) =>
              x.status === "error" ? (
                <span className="flex flex-wrap items-center gap-2">
                  <StatusFor status="returned" />
                  <span className="text-sm text-fg-muted">
                    {formatDate(x.returnedOn)} · {returnLabel(x.returnCode, x.failureReason)}
                  </span>
                </span>
              ) : (
                <StatusFor status="received" />
              ),
          },
          { id: "amount", header: "Amount", numeric: true, cell: (x) => formatCents(x.amountCents) },
        ];
        const lineActions = (l: CapitalCallLine) => {
          const items: ActionMenuItem[] = [];
          if (call.status === "draft")
            items.push({
              id: "edit",
              label: "Edit amount",
              onSelect: () => setDialog({ kind: "edit", line: l }),
            });
          if (call.status === "active" && compareCents(l.paidCents, l.amountCents) < 0)
            items.push({
              id: "pay",
              label: "Record payment",
              onSelect: () => setDialog({ kind: "pay", line: l }),
            });
          return items.length ? <ActionMenu label={`Actions for ${l.legalName}`} items={items} /> : null;
        };
        return (
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  Capital call due {formatDate(call.dueDate)}
                </h1>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-fg-muted">
                  <StatusFor status={call.status} />
                  <span>
                    {call.mode === "pct_of_unfunded"
                      ? `${formatPercent(call.pct, 2)} of unfunded commitments`
                      : "Fixed amount"}
                  </span>
                  {call.activatedQuietly ? <span>· Activated without notices</span> : null}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {call.status === "draft" ? (
                  <Button onClick={() => setDialog({ kind: "activate" })}>Activate call</Button>
                ) : null}
                {call.status === "active" ? (
                  <>
                    <Button variant="secondary" onClick={() => setDialog({ kind: "remind" })}>
                      Send reminders
                    </Button>
                    <Button variant="secondary" onClick={() => setDialog({ kind: "close" })}>
                      Close call
                    </Button>
                  </>
                ) : null}
                {call.payments.length === 0 && call.paidCents === "0" && call.status !== "closed" ? (
                  <Button
                    variant="ghost"
                    className="text-danger"
                    onClick={() => setDialog({ kind: "delete" })}
                  >
                    Delete
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <StatTile
                label="Called"
                value={formatCents(call.totalCents)}
                sublabel={`${call.lines.length} investors`}
              />
              <StatTile
                label="Received"
                value={formatCents(call.paidCents)}
                sublabel={`${call.lines.filter((l) => l.status === "paid").length} paid in full`}
              />
              <StatTile
                label="Outstanding"
                value={formatCents(outstanding)}
                sublabelTone={outstanding === "0" ? "success" : "neutral"}
                sublabel={outstanding === "0" ? "Fully funded" : undefined}
              />
            </div>

            <ResponsiveTable
              caption="Investor amounts"
              captionVisible
              columns={lineColumns}
              rows={call.lines}
              rowKey={(l) => l.id}
              rowActions={lineActions}
            />

            {call.payments.length ? (
              <ResponsiveTable
                caption="Payments received"
                captionVisible
                columns={paymentColumns}
                rows={call.payments}
                rowKey={(x) => x.id}
                rowActions={(x) =>
                  x.method === "ach" && x.status !== "error" ? (
                    <ActionMenu
                      label={`Actions for the payment from ${payer(x)}`}
                      items={[
                        {
                          id: "return",
                          label: "Record ACH return",
                          onSelect: () => setDialog({ kind: "return", payment: x }),
                        },
                      ]}
                    />
                  ) : null
                }
              />
            ) : null}

            {dialog?.kind === "return" ? (
              <PaymentReturnDialog
                title={`Record returned payment from ${payer(dialog.payment)}`}
                description={`${formatCents(dialog.payment.amountCents)} becomes due again and comes off the investor's contributions.${call.status === "closed" ? " This reopens the call." : ""}`}
                onClose={close}
                onSubmit={async (body) => {
                  query.setData(
                    (await capitalCallsApi.returnPayment(call.id, dialog.payment.id, body)).capitalCall,
                  );
                  toast.show({ title: "Return recorded", tone: "success" });
                }}
              />
            ) : null}

            {dialog?.kind === "edit" ? (
              <EditLineDialog
                call={call}
                line={dialog.line}
                onClose={close}
                onDone={(c) => {
                  query.setData(c);
                  toast.show({ title: "Amount updated", tone: "success" });
                }}
              />
            ) : null}
            {dialog?.kind === "pay" ? (
              <PaymentDialog
                call={call}
                line={dialog.line}
                onClose={close}
                onDone={(c) => {
                  query.setData(c);
                  toast.show({ title: "Payment recorded", tone: "success" });
                }}
              />
            ) : null}
            <ConfirmDialog
              open={dialog?.kind === "activate"}
              onClose={close}
              title="Activate capital call"
              description="Amounts are locked once the call is active."
              confirmLabel="Activate"
              onConfirm={async () => {
                const r = await capitalCallsApi.activate(call.id, !notify);
                query.setData(r.capitalCall);
                toast.show({
                  title: "Capital call activated",
                  description: notify ? `${r.noticesQueued} notices queued.` : "No notices were sent.",
                  tone: "success",
                });
              }}
            >
              <Checkbox
                label="Email a notice to each investor"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                hint="Notices link to the portal; they never include amounts or bank details."
              />
            </ConfirmDialog>
            <ConfirmDialog
              open={dialog?.kind === "remind"}
              onClose={close}
              title="Send reminders"
              description="Only investors who haven't paid in full receive a reminder."
              confirmLabel="Send reminders"
              onConfirm={async () => {
                const r = await capitalCallsApi.remind(call.id);
                toast.show({ title: `${r.remindersQueued} reminders queued`, tone: "success" });
              }}
            />
            <ConfirmDialog
              open={dialog?.kind === "close"}
              onClose={close}
              title="Close capital call"
              description="No more payments can be recorded once the call is closed."
              confirmLabel="Close call"
              onConfirm={async () => {
                await capitalCallsApi.close(call.id);
                query.reload();
              }}
            />
            <ConfirmDialog
              open={dialog?.kind === "delete"}
              onClose={close}
              title="Delete capital call"
              description="This permanently removes the call. It isn't possible once any funding is received."
              confirmLabel="Delete call"
              variant="danger"
              onConfirm={async () => {
                await capitalCallsApi.remove(call.id);
                router.push(`/app/capital-calls?fund=${call.fundId}`);
              }}
            />
          </div>
        );
      }}
    </QueryView>
  );
}
