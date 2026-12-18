// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Badge, StatusPill } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import type { BankDetailsInput, BankDetailsStatus } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

/**
 * Bank details are confirmed for each distribution and never kept on file (QUESTIONS.md #39). Shared
 * by the investor portal and the sponsor's distribution page.
 */

export interface BankDetailsForm {
  routingNumber: string;
  accountNumber: string;
  accountNumberAgain: string;
  accountType: "checking" | "savings";
}

export const EMPTY_BANK_FORM: BankDetailsForm = {
  routingNumber: "",
  accountNumber: "",
  accountNumberAgain: "",
  accountType: "checking",
};

/** ABA routing number checksum (weights 3, 7, 1). */
export function isValidRoutingNumber(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false;
  const d = [...routing].map(Number);
  const sum = 3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!);
  return sum % 10 === 0;
}

const digits = (v: string) => v.replace(/[\s-]/g, "");

export function validateBankForm(f: BankDetailsForm): Record<string, string> {
  const e: Record<string, string> = {};
  const routing = digits(f.routingNumber);
  const account = digits(f.accountNumber);
  if (!/^\d{9}$/.test(routing)) e.routingNumber = "Enter the 9-digit routing number.";
  else if (!isValidRoutingNumber(routing))
    e.routingNumber = "That routing number isn't valid. Check it against a check or your bank.";
  if (!/^\d{4,17}$/.test(account)) e.accountNumber = "Enter the account number, 4 to 17 digits.";
  else if (digits(f.accountNumberAgain) !== account)
    e.accountNumberAgain = "The account numbers don't match.";
  return e;
}

export function toBankInput(f: BankDetailsForm): BankDetailsInput {
  return {
    routingNumber: digits(f.routingNumber),
    accountNumber: digits(f.accountNumber),
    accountType: f.accountType,
  };
}

export function BankDetailsFields({
  value,
  onChange,
  errors,
}: {
  value: BankDetailsForm;
  onChange: (f: BankDetailsForm) => void;
  errors: Record<string, string>;
}) {
  const set = (k: keyof BankDetailsForm) => (e: { target: { value: string } }) =>
    onChange({ ...value, [k]: e.target.value });
  return (
    <>
      <Input
        label="Routing number"
        hint="9 digits, printed at the bottom left of a check."
        inputMode="numeric"
        autoComplete="off"
        maxLength={11}
        value={value.routingNumber}
        onChange={set("routingNumber")}
        error={errors.routingNumber}
      />
      <Input
        label="Account number"
        inputMode="numeric"
        autoComplete="off"
        maxLength={21}
        value={value.accountNumber}
        onChange={set("accountNumber")}
        error={errors.accountNumber}
      />
      <Input
        label="Account number again"
        hint="To catch typos. A wrong number can send the payment to someone else."
        inputMode="numeric"
        autoComplete="off"
        maxLength={21}
        onPaste={(e) => e.preventDefault()}
        value={value.accountNumberAgain}
        onChange={set("accountNumberAgain")}
        error={errors.accountNumberAgain}
      />
      <Select
        label="Account type"
        value={value.accountType}
        onChange={set("accountType")}
        options={[
          { value: "checking", label: "Checking" },
          { value: "savings", label: "Savings" },
        ]}
      />
    </>
  );
}

/** "Checking ending 6789", for a confirmed account. */
export function accountLabel(s: BankDetailsStatus): string {
  const type = s.accountType === "savings" ? "Savings" : "Checking";
  return `${type} ending ${s.accountLast4 ?? "????"}`;
}

export function isOnHold(s: BankDetailsStatus, now = Date.now()): boolean {
  return s.state === "confirmed" && s.usableAfter !== null && new Date(s.usableAfter).getTime() > now;
}

/** Status pill: what the sponsor or investor needs to know at a glance. */
export function BankDetailsStatusPill({ status }: { status: BankDetailsStatus }) {
  switch (status.state) {
    case "needed":
      return <StatusPill tone="warning">Needed</StatusPill>;
    case "confirmed":
      return isOnHold(status) ? (
        <StatusPill tone="info">On hold until {formatDateTime(status.usableAfter)}</StatusPill>
      ) : (
        <StatusPill tone="success">Ready</StatusPill>
      );
    case "erased":
      return <StatusPill tone="neutral">Paid; account number erased</StatusPill>;
    default:
      return <StatusPill tone="neutral">Not paid by ACH</StatusPill>;
  }
}

/** Compared with the account used for this investor's previous distribution. */
export function AccountChangeBadge({ status }: { status: BankDetailsStatus }) {
  if (status.state !== "confirmed" && status.state !== "erased") return null;
  if (status.matchesPrevious === true) return <Badge tone="success">Same as last time</Badge>;
  if (status.matchesPrevious === false) return <Badge tone="danger">Changed since last time</Badge>;
  return <Badge tone="neutral">First distribution by ACH</Badge>;
}
