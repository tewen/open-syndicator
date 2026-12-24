// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import type { PaymentReturnRequest } from "@/lib/api";
import { todayIso } from "@/lib/format";

/** The return codes sponsors are likely to see; any other can be typed in. */
const CODES = [
  ["R01", "Not enough money in the account"],
  ["R02", "Account closed"],
  ["R03", "No account found, or the name doesn't match"],
  ["R04", "Account number isn't valid"],
  ["R08", "Payment stopped"],
  ["R10", "Account holder says it wasn't authorized"],
  ["R16", "Account frozen"],
  ["R20", "Account can't take ACH payments"],
  ["R23", "Credit refused by the receiver"],
] as const;

export function returnLabel(code?: string | null, reason?: string | null): string {
  const known = CODES.find(([c]) => c === code)?.[1];
  return [code, reason || known].filter(Boolean).join(": ");
}

/** Record that the bank returned or rejected an ACH payment. */
export function PaymentReturnDialog({
  title,
  description,
  onClose,
  onSubmit,
}: {
  title: string;
  description: ReactNode;
  onClose: () => void;
  onSubmit: (body: PaymentReturnRequest) => Promise<void>;
}) {
  const [choice, setChoice] = useState("");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayIso());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const needsReason = choice === "none";
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={title}
      description={description}
      confirmLabel="Record return"
      variant="danger"
      validate={() => {
        const e: Record<string, string> = {};
        if (!choice) e.choice = "Choose what the bank reported.";
        if (choice === "other" && !/^R\d{2}$/.test(code.trim().toUpperCase()))
          e.code = "Return codes look like R01.";
        if (needsReason && !reason.trim()) e.reason = "Explain what went wrong.";
        if (!date) e.date = "Enter the date.";
        else if (date > todayIso()) e.date = "The date can't be in the future.";
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={() => {
        const returnCode = choice === "other" ? code.trim().toUpperCase() : choice;
        return onSubmit({
          ...(needsReason ? {} : { returnCode }),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          returnedOn: date,
        });
      }}
    >
      <Select
        label="What the bank reported"
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        placeholder="Choose one"
        options={[
          ...CODES.map(([value, text]) => ({ value, label: `${value}: ${text}` })),
          { value: "other", label: "Another return code" },
          { value: "none", label: "Failed without a return code" },
        ]}
        error={errors.choice}
      />
      {choice === "other" ? (
        <Input
          label="Return code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          error={errors.code}
          maxLength={3}
          autoComplete="off"
        />
      ) : null}
      <Input
        label={needsReason ? "Reason" : "Note"}
        optional={!needsReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={errors.reason}
        maxLength={300}
      />
      <Input
        label="Date returned"
        type="date"
        value={date}
        max={todayIso()}
        onChange={(e) => setDate(e.target.value)}
        error={errors.date}
      />
    </ConfirmDialog>
  );
}
