// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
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
  ApiError,
  distributionsApi,
  errorMessage,
  isApiError,
  saveFile,
  settingsApi,
  type Distribution,
  type DistributionBankDetails,
  type DistributionLine,
  type MarkPaidRequest,
  type NachaExportRequest,
  type NachaSettings,
  type WaterfallTier,
} from "@/lib/api";
import { formatDate, humanize, todayIso } from "@/lib/format";
import { compareCents, formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";
import {
  AccountChangeBadge,
  BankDetailsFields,
  BankDetailsStatusPill,
  EMPTY_BANK_FORM,
  accountLabel,
  toBankInput,
  validateBankForm,
  type BankDetailsForm,
} from "@/components/payments/BankDetails";
import { NACHA_FIELDS } from "./nacha";
import { PaymentReturnDialog, returnLabel } from "./PaymentReturnDialog";
import { StatusFor } from "./status";
import { TIER_LABEL } from "./tierLabels";

const PAYABLE = ["authorized", "sending", "partially_failed"];

type DialogState =
  | { kind: "confirm" | "authorize" | "pay" | "nacha" | "positivePay" }
  | { kind: "override"; line: DistributionLine }
  | { kind: "bank"; row: DistributionBankDetails }
  | { kind: "return"; entityId: string; legalName: string }
  | null;

/** States in which investors can be asked for, and can enter, bank details. */
const BANK_OPEN = ["confirmed", "authorized", "sending", "partially_failed"];

function BankDetailsSection({
  dist,
  onEnter,
  onRequested,
}: {
  dist: Distribution;
  onEnter: (row: DistributionBankDetails) => void;
  onRequested: () => void;
}) {
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const rows = dist.bankDetails.filter((b) => b.distributionMethod === "ach");
  if (rows.length === 0 || dist.status === "draft") return null;
  const open = BANK_OPEN.includes(dist.status);
  const needed = rows.filter((r) => r.state === "needed").length;
  const columns: Column<DistributionBankDetails>[] = [
    { id: "investor", header: "Investor", primary: true, cell: (r) => r.legalName },
    { id: "amount", header: "Unpaid", numeric: true, cell: (r) => formatCents(r.unpaidCents) },
    { id: "status", header: "Status", cell: (r) => <BankDetailsStatusPill status={r} /> },
    {
      id: "account",
      header: "Account",
      cell: (r) =>
        r.state === "confirmed" || r.state === "erased" ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>
              {accountLabel(r)} · {r.routingNumber}
            </span>
            <AccountChangeBadge status={r} />
          </span>
        ) : (
          <span className="text-fg-muted">—</span>
        ),
    },
    {
      id: "by",
      header: "Entered by",
      hideOnMobile: true,
      cell: (r) =>
        r.confirmedAs ? (
          <span>
            {r.confirmedAs === "investor" ? "Investor" : "Your team"}, {formatDate(r.confirmedAt)}
          </span>
        ) : (
          <span className="text-fg-muted">—</span>
        ),
    },
  ];
  return (
    <Card
      title="Bank details"
      description={
        dist.bankDetailsRequestedAt
          ? `Requested ${formatDate(dist.bankDetailsRequestedAt)}. Investors confirm their account for each distribution; nothing is kept on file. New or changed accounts wait 24 hours before they can be paid.`
          : "Bank details aren't kept on file. Ask investors paid by ACH to confirm their account for this distribution."
      }
      actions={
        open && needed > 0 ? (
          <Button
            variant={dist.bankDetailsRequestedAt ? "secondary" : "primary"}
            loading={sending}
            onClick={async () => {
              setSending(true);
              try {
                const r = await distributionsApi.requestBankDetails(dist.id);
                toast.show({
                  title: r.emails
                    ? `Emailed ${r.emails} ${r.emails === 1 ? "person" : "people"}`
                    : "No emails sent",
                  description: r.emails
                    ? undefined
                    : "Everyone who still needs to confirm was already emailed today, or has no email address.",
                  tone: "success",
                });
                onRequested();
              } catch (err) {
                if (!(isApiError(err) && err.redirecting))
                  toast.show({
                    title: "Couldn't send the request",
                    description: errorMessage(err),
                    tone: "danger",
                  });
              } finally {
                setSending(false);
              }
            }}
          >
            {dist.bankDetailsRequestedAt ? "Send reminder" : "Request bank details"}
          </Button>
        ) : null
      }
      flush
    >
      <div className="px-4 pb-4 sm:px-5 sm:pb-5">
        <ResponsiveTable
          caption="Bank details by investor"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.entityId}
          rowActions={
            open
              ? (r) =>
                  r.state === "needed" || r.state === "confirmed" ? (
                    <ActionMenu
                      label={`Bank details for ${r.legalName}`}
                      items={[
                        {
                          id: "enter",
                          label: r.state === "needed" ? "Enter for the investor" : "Replace",
                          onSelect: () => onEnter(r),
                        },
                      ]}
                    />
                  ) : null
              : undefined
          }
        />
      </div>
    </Card>
  );
}

function EnterBankDialog({
  dist,
  row,
  onClose,
  onDone,
}: {
  dist: Distribution;
  row: DistributionBankDetails;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<BankDetailsForm>(EMPTY_BANK_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Enter bank details for ${row.legalName}`}
      description="Only enter details the investor gave you directly, and verify them by phone with a number you already have. Every owner and signer is emailed, and a new account waits 24 hours before it can be paid."
      confirmLabel="Save bank details"
      validate={() => {
        const e = validateBankForm(form);
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const { usableAfter } = await distributionsApi.enterBankDetails(
          dist.id,
          row.entityId,
          toBankInput(form),
        );
        toast.show({
          title: "Bank details saved",
          description:
            new Date(usableAfter).getTime() > Date.now()
              ? "This account is new for the investor, so it's on hold for 24 hours."
              : "Same account as the investor's last distribution.",
          tone: "success",
        });
        onDone();
      }}
    >
      <BankDetailsFields value={form} onChange={setForm} errors={errors} />
    </ConfirmDialog>
  );
}

function sumCents(a: string, b: string): string {
  return (BigInt(a) + BigInt(b)).toString();
}

/** Integer percentage of part/whole with BigInt math (for bar widths only). */
function pctOf(part: string, whole: string): number {
  const w = BigInt(whole);
  if (w === 0n) return 0;
  return Number((BigInt(part) * 1000n) / w) / 10;
}

function TierBreakdown({ dist, tiers }: { dist: Distribution; tiers: WaterfallTier[] | undefined }) {
  const order = tiers?.map((t) => t.id) ?? Object.keys(dist.byTier);
  const ids = [
    ...order.filter((id) => dist.byTier[id]),
    ...Object.keys(dist.byTier).filter((id) => !order.includes(id)),
  ];
  const rows = ids.map((id) => {
    const t = dist.byTier[id]!;
    const type = tiers?.find((x) => x.id === id)?.type;
    return { id, type, lp: t.lpCents, gp: t.gpCents, total: sumCents(t.lpCents, t.gpCents) };
  });
  const columns: Column<(typeof rows)[number]>[] = [
    {
      id: "tier",
      header: "Tier",
      primary: true,
      cell: (r) => (r.type ? `${TIER_LABEL[r.type]} (${r.id})` : r.id),
    },
    { id: "lp", header: "Investors", numeric: true, cell: (r) => formatCents(r.lp) },
    { id: "gp", header: "Sponsor (GP)", numeric: true, cell: (r) => formatCents(r.gp) },
    { id: "total", header: "Tier total", numeric: true, cell: (r) => formatCents(r.total) },
    {
      id: "split",
      header: "Split",
      hideOnMobile: true,
      cell: (r) => {
        const lp = pctOf(r.lp, r.total);
        return (
          <span className="flex min-w-32 items-center gap-2">
            <span
              className="flex h-2.5 flex-1 overflow-hidden rounded-full bg-surface-sunken"
              aria-hidden="true"
            >
              <span className="h-full bg-brand" style={{ width: `${lp}%` }} />
              <span className="h-full bg-warning" style={{ width: `${r.total === "0" ? 0 : 100 - lp}%` }} />
            </span>
            <span className="num text-xs text-fg-muted">
              {r.total === "0" ? "—" : `${lp}% / ${Math.round((100 - lp) * 10) / 10}%`}
            </span>
          </span>
        );
      },
    },
  ];
  return (
    <Card
      title="Breakdown by tier"
      description="How the waterfall divided this distribution between investors and the sponsor."
      flush
    >
      <div className="px-4 pb-4 sm:px-5 sm:pb-5">
        <ResponsiveTable caption="Breakdown by tier" columns={columns} rows={rows} rowKey={(r) => r.id} />
      </div>
    </Card>
  );
}

function OverrideDialog({
  dist,
  line,
  onClose,
  onDone,
}: {
  dist: Distribution;
  line: DistributionLine;
  onClose: () => void;
  onDone: (d: Distribution) => void;
}) {
  const [amount, setAmount] = useState<string | null>(line.amountCents);
  const [deduction, setDeduction] = useState<string | null>(line.deductionCents);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Override ${line.legalName ?? "line"}`}
      description="Manual changes are logged with your reason. The distribution total follows the lines."
      confirmLabel="Save override"
      validate={() => {
        const e: Record<string, string> = {};
        if (!amount) e.amount = "Enter the gross amount.";
        if (deduction === null || deduction === "") e.deduction = "Enter a deduction, or 0.00.";
        if (amount && deduction && compareCents(deduction, amount) > 0)
          e.deduction = "The deduction can't exceed the gross amount.";
        if (reason.trim().length < 3) e.reason = "Explain the override (at least 3 characters).";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () =>
        onDone(
          (
            await distributionsApi.editLine(dist.id, line.id, {
              amountCents: amount!,
              deductionCents: deduction!,
              reason: reason.trim(),
            })
          ).distribution,
        )
      }
    >
      <MoneyInput
        label="Gross amount"
        valueCents={amount ?? undefined}
        onChangeCents={setAmount}
        error={errors.amount}
      />
      <MoneyInput
        label="Deduction"
        hint="For example withholding or fees owed."
        valueCents={deduction ?? undefined}
        onChangeCents={setDeduction}
        error={errors.deduction}
      />
      <Textarea
        label="Reason"
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={errors.reason}
        maxLength={500}
      />
    </ConfirmDialog>
  );
}

function NachaDialog({ dist, onClose }: { dist: Distribution; onClose: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState<Record<string, string>>({
    effectiveEntryDate: todayIso(),
    secCode: "PPD",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Prefill from the organization's saved bank details; offer to save them when new or changed.
  const [saved, setSaved] = useState<NachaSettings | null | undefined>(undefined);
  const [remember, setRemember] = useState(true);
  useEffect(() => {
    const ctrl = new AbortController();
    settingsApi
      .nacha(ctrl.signal)
      .then(({ settings }) => {
        setSaved(settings);
        if (settings) setForm((f) => ({ ...f, ...(settings as unknown as Record<string, string>) }));
      })
      .catch(() => setSaved(null));
    return () => ctrl.abort();
  }, []);
  const originator = (): NachaSettings => {
    const o = Object.fromEntries(NACHA_FIELDS.map((f) => [f.key, (form[f.key] ?? "").trim()]));
    return { ...o, secCode: form.secCode === "CCD" ? "CCD" : "PPD" } as NachaSettings;
  };
  const changed =
    saved === null ||
    (saved !== undefined &&
      Object.entries(originator()).some(([k, v]) => (saved as unknown as Record<string, string>)[k] !== v));
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Export NACHA file"
      description="Creates an ACH file with one payment per investor whose bank details are confirmed and past the 24-hour hold. Upload it to your bank, then mark the lines paid; that erases the account numbers."
      confirmLabel="Download file"
      validate={() => {
        const e: Record<string, string> = {};
        for (const f of NACHA_FIELDS) {
          const v = (form[f.key] ?? "").trim();
          if (!v) e[f.key] = "Required.";
          else if (f.pattern && !f.pattern.test(v)) e[f.key] = "Check the format.";
          else if (f.max && v.length > f.max) e[f.key] = `Use ${f.max} characters or fewer.`;
        }
        if (!form.effectiveEntryDate) e.effectiveEntryDate = "Required.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const details = originator();
        if (changed && remember) {
          await settingsApi.saveNacha(details);
          setSaved(details);
        }
        const body: NachaExportRequest = { ...details, effectiveEntryDate: form.effectiveEntryDate ?? "" };
        saveFile(await distributionsApi.exportNacha(dist.id, body));
        toast.show({ title: "NACHA file downloaded", tone: "success" });
      }}
    >
      {NACHA_FIELDS.map((f) => (
        <Input
          key={f.key}
          label={f.label}
          hint={f.hint}
          value={form[f.key] ?? ""}
          onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
          error={errors[f.key]}
          inputMode={f.pattern ? "numeric" : undefined}
          autoComplete="off"
        />
      ))}
      <Input
        label="Effective entry date"
        type="date"
        value={form.effectiveEntryDate ?? ""}
        onChange={(e) => setForm({ ...form, effectiveEntryDate: e.target.value })}
        error={errors.effectiveEntryDate}
      />
      <Select
        label="Entry class"
        value={form.secCode ?? "PPD"}
        onChange={(e) => setForm({ ...form, secCode: e.target.value })}
        options={[
          { value: "PPD", label: "PPD (individual accounts)" },
          { value: "CCD", label: "CCD (business accounts)" },
        ]}
      />
      {changed ? (
        <Checkbox
          label={
            saved
              ? "Update the saved bank details for future exports"
              : "Save these bank details for future exports"
          }
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
        />
      ) : null}
    </ConfirmDialog>
  );
}

/** An investor's lines whose ACH payment stands. One ACH entry covers them all, so they return together. */
function returnableLines(dist: Distribution, entityId: string | null): DistributionLine[] {
  if (!entityId) return [];
  return dist.lines.filter(
    (l) =>
      l.entityId === entityId &&
      l.paymentMethod === "ach" &&
      !!l.paymentStatus &&
      l.paymentStatus !== "error" &&
      l.netCents !== "0",
  );
}

export function DistributionDetail({ id }: { id: string }) {
  const toast = useToast();
  const query = useQuery((s) => distributionsApi.get(id, s).then((r) => r.distribution), [id]);
  const fundId = query.data?.fundId;
  const planId = query.data?.planId;
  const plans = useQuery(fundId ? (s) => distributionsApi.plans(fundId, s) : null, [fundId]);
  const plan = plans.data?.items.find((p) => p.id === planId);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [tierFilter, setTierFilter] = useState("");
  const [note, setNote] = useState("");
  const [payMethod, setPayMethod] = useState<MarkPaidRequest["method"]>("wire");
  const [account, setAccount] = useState("");
  const [accountError, setAccountError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const close = () => setDialog(null);
  const updated = (d: Distribution, title: string) => {
    query.setData(d);
    toast.show({ title, tone: "success" });
  };

  return (
    <QueryView query={query} what="This distribution">
      {(dist) => {
        const lp = Object.values(dist.byTier).reduce((s, t) => sumCents(s, t.lpCents), "0");
        const gp = Object.values(dist.byTier).reduce((s, t) => sumCents(s, t.gpCents), "0");
        const lines = tierFilter ? dist.lines.filter((l) => l.tierId === tierFilter) : dist.lines;
        const payable = PAYABLE.includes(dist.status);
        const lineColumns: Column<DistributionLine>[] = [
          { id: "payee", header: "Payee", primary: true, cell: (l) => l.legalName ?? "—" },
          { id: "tier", header: "Tier", cell: (l) => <span className="font-mono text-sm">{l.tierId}</span> },
          { id: "kind", header: "Kind", cell: (l) => humanize(l.kind), hideOnMobile: true },
          { id: "gross", header: "Gross", numeric: true, cell: (l) => formatCents(l.amountCents) },
          {
            id: "ded",
            header: "Deduction",
            numeric: true,
            cell: (l) => formatCents(l.deductionCents),
            hideOnMobile: true,
          },
          { id: "net", header: "Net", numeric: true, cell: (l) => formatCents(l.netCents) },
          {
            id: "pay",
            header: "Payment",
            cell: (l) =>
              l.participant === "gp" ? (
                <span className="text-fg-muted">—</span>
              ) : l.paymentStatus === "error" ? (
                <span className="flex flex-wrap items-center gap-2">
                  <StatusFor status="returned" />
                  <span className="text-sm text-fg-muted">{returnLabel(l.returnCode, l.failureReason)}</span>
                </span>
              ) : (
                <StatusFor status={l.paymentStatus ?? "unpaid"} />
              ),
          },
        ];
        return (
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  Distribution on {formatDate(dist.date)}
                </h1>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-fg-muted">
                  <StatusFor status={dist.status} />
                  <span>{humanize(dist.classification)}</span>
                  {plan ? (
                    <span>
                      · {plan.name} (version {plan.version})
                    </span>
                  ) : null}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {dist.status === "draft" ? (
                  <Button onClick={() => setDialog({ kind: "confirm" })}>Confirm</Button>
                ) : null}
                {dist.status === "confirmed" ? (
                  <Button onClick={() => setDialog({ kind: "authorize" })}>Authorize payment</Button>
                ) : null}
                {payable ? <Button onClick={() => setDialog({ kind: "pay" })}>Mark paid</Button> : null}
                {payable || dist.status === "completed" ? (
                  <ActionMenu
                    label="Export"
                    showLabel
                    items={[
                      ...(payable
                        ? [
                            {
                              id: "nacha",
                              label: "NACHA (ACH) file",
                              onSelect: () => setDialog({ kind: "nacha" }),
                            },
                            {
                              id: "pp",
                              label: "Positive pay file",
                              onSelect: () => setDialog({ kind: "positivePay" }),
                            },
                          ]
                        : []),
                      {
                        id: "register",
                        label: exporting ? "Preparing payment register…" : "Payment register (CSV)",
                        disabled: exporting,
                        onSelect: async () => {
                          setExporting(true);
                          try {
                            saveFile(await distributionsApi.exportRegister(dist.id));
                          } catch (err) {
                            if (!(isApiError(err) && err.redirecting))
                              toast.show({
                                title: "Export failed",
                                description: errorMessage(err),
                                tone: "danger",
                              });
                          } finally {
                            setExporting(false);
                          }
                        },
                      },
                    ]}
                  />
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <StatTile
                label="Total distributed"
                value={formatCents(dist.totalCents)}
                sublabel={
                  dist.linesTotalCents === dist.totalCents
                    ? "Lines reconcile to the total"
                    : "Lines don't match the total"
                }
                sublabelTone={dist.linesTotalCents === dist.totalCents ? "success" : "danger"}
              />
              <StatTile label="To investors" value={formatCents(lp)} />
              <StatTile label="To sponsor (GP)" value={formatCents(gp)} />
            </div>

            <TierBreakdown dist={dist} tiers={plan?.tiers} />

            <BankDetailsSection
              dist={dist}
              onEnter={(row) => setDialog({ kind: "bank", row })}
              onRequested={query.reload}
            />

            <section aria-labelledby="lines-h" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="lines-h" className="text-lg font-semibold">
                  Line items
                </h2>
                <Select
                  label="Tier"
                  className="w-full sm:w-64"
                  value={tierFilter}
                  onChange={(e) => setTierFilter(e.target.value)}
                  placeholder="All tiers"
                  options={Object.keys(dist.byTier).map((t) => ({ value: t, label: t }))}
                />
              </div>
              <ResponsiveTable
                caption="Line items"
                columns={lineColumns}
                rows={lines}
                rowKey={(l) => l.id}
                rowActions={
                  dist.status === "draft"
                    ? (l) => (
                        <ActionMenu
                          label={`Actions for ${l.legalName ?? "line"}`}
                          items={[
                            {
                              id: "override",
                              label: "Override amount",
                              onSelect: () => setDialog({ kind: "override", line: l }),
                            },
                          ]}
                        />
                      )
                    : (l) =>
                        returnableLines(dist, l.entityId).includes(l) ? (
                          <ActionMenu
                            label={`Actions for ${l.legalName ?? "line"}`}
                            items={[
                              {
                                id: "return",
                                label: "Record ACH return",
                                onSelect: () =>
                                  setDialog({
                                    kind: "return",
                                    entityId: l.entityId!,
                                    legalName: l.legalName ?? "this investor",
                                  }),
                              },
                            ]}
                          />
                        ) : null
                }
              />
            </section>

            {dialog?.kind === "override" ? (
              <OverrideDialog
                dist={dist}
                line={dialog.line}
                onClose={close}
                onDone={(d) => updated(d, "Line updated")}
              />
            ) : null}
            {dialog?.kind === "return" ? (
              <PaymentReturnDialog
                title={`Record returned payment to ${dialog.legalName}`}
                description={`Covers the investor's whole ACH payment of ${formatCents(
                  returnableLines(dist, dialog.entityId).reduce((s, l) => sumCents(s, l.netCents), "0"),
                )}. It comes off their distributions, and they'll need to confirm bank details again before you can repay them by ACH.`}
                onClose={close}
                onSubmit={async (body) =>
                  updated(
                    (await distributionsApi.returnPayment(dist.id, dialog.entityId, body)).distribution,
                    "Return recorded",
                  )
                }
              />
            ) : null}
            {dialog?.kind === "nacha" ? <NachaDialog dist={dist} onClose={close} /> : null}
            {dialog?.kind === "bank" ? (
              <EnterBankDialog dist={dist} row={dialog.row} onClose={close} onDone={query.reload} />
            ) : null}
            <ConfirmDialog
              open={dialog?.kind === "confirm"}
              onClose={close}
              title="Confirm distribution"
              description="Confirming locks the line items and the plan version. Another admin may need to authorize payment."
              confirmLabel="Confirm"
              onConfirm={async () =>
                updated((await distributionsApi.confirm(dist.id)).distribution, "Distribution confirmed")
              }
            />
            <ConfirmDialog
              open={dialog?.kind === "authorize"}
              onClose={close}
              title="Authorize payment"
              description="You'll be asked to confirm your identity. With dual control on, the admin who created or confirmed this distribution can't authorize it."
              confirmLabel="Authorize"
              onConfirm={async () => {
                try {
                  updated(
                    (await distributionsApi.authorize(dist.id, note.trim() || undefined)).distribution,
                    "Payment authorized",
                  );
                } catch (err) {
                  if (isApiError(err) && err.code === "dual_control_required") {
                    throw new ApiError(
                      403,
                      err.code,
                      "A different admin must authorize this distribution. Ask another administrator to review and authorize it.",
                    );
                  }
                  throw err;
                }
              }}
            >
              <Textarea
                label="Note"
                optional
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
              />
            </ConfirmDialog>
            <ConfirmDialog
              open={dialog?.kind === "pay"}
              onClose={close}
              title="Mark lines paid"
              description="Records payment for every unpaid investor line and posts it to each investor's ledger."
              confirmLabel="Mark paid"
              onConfirm={async () =>
                updated(
                  (await distributionsApi.markPaid(dist.id, { method: payMethod })).distribution,
                  "Payments recorded",
                )
              }
            >
              <Select
                label="Payment method"
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as MarkPaidRequest["method"])}
                options={[
                  { value: "wire", label: "Wire" },
                  { value: "ach", label: "ACH" },
                  { value: "check", label: "Check" },
                  { value: "manual", label: "Other" },
                ]}
              />
            </ConfirmDialog>
            <ConfirmDialog
              open={dialog?.kind === "positivePay"}
              onClose={close}
              title="Export positive pay file"
              description="Lists issued checks so your bank can verify them."
              confirmLabel="Download file"
              validate={() => {
                const ok = /^\d{4,17}$/.test(account.trim());
                setAccountError(
                  ok ? undefined : "Enter the 4 to 17 digit account number checks are drawn on.",
                );
                return ok;
              }}
              onConfirm={async () => {
                saveFile(await distributionsApi.exportPositivePay(dist.id, account.trim()));
              }}
            >
              <Input
                label="Issuing account number"
                inputMode="numeric"
                autoComplete="off"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                error={accountError}
              />
            </ConfirmDialog>
          </div>
        );
      }}
    </QueryView>
  );
}
