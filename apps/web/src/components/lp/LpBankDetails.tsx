// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { QueryView } from "@/components/data/QueryView";
import {
  AccountChangeBadge,
  BankDetailsFields,
  BankDetailsStatusPill,
  EMPTY_BANK_FORM,
  accountLabel,
  isOnHold,
  toBankInput,
  validateBankForm,
  type BankDetailsForm,
} from "@/components/payments/BankDetails";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { lpApi, type LpBankDetailsItem } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { useQuery } from "@/lib/use-query";

function ConfirmBankDialog({
  item,
  onClose,
  onDone,
}: {
  item: LpBankDetailsItem;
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
      title={`Bank details for ${item.entityName}`}
      description={`For the ${formatCents(item.amountCents)} distribution from ${item.fundName} on ${formatDate(item.distributionDate)}. You'll be asked to confirm it's you. The account number is used for this payment only, then erased.`}
      confirmLabel="Confirm bank details"
      validate={() => {
        const e = validateBankForm(form);
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const { usableAfter } = await lpApi.confirmBankDetails(
          item.distributionId,
          item.entityId,
          toBankInput(form),
        );
        const held = new Date(usableAfter).getTime() > Date.now();
        toast.show({
          title: "Bank details confirmed",
          description: held
            ? `This is a new account, so for your security it can be paid from ${formatDateTime(usableAfter)}.`
            : "It's the same account as last time.",
          tone: "success",
        });
        onDone();
      }}
    >
      <BankDetailsFields value={form} onChange={setForm} errors={errors} />
    </ConfirmDialog>
  );
}

export function LpBankDetails() {
  const query = useQuery((s) => lpApi.bankDetails(s), []);
  const [editing, setEditing] = useState<LpBankDetailsItem | null>(null);
  return (
    <QueryView query={query} what="Your bank details">
      {({ items }) =>
        items.length === 0 ? (
          <EmptyState
            title="Nothing to confirm"
            description="When a sponsor is ready to pay you a distribution by direct deposit, it will appear here so you can confirm the account to pay."
          />
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-fg-muted">
              Bank details aren&apos;t kept on file. Confirm the account for each distribution; the account
              number is erased once the payment is made. A new account can be paid 24 hours after you enter
              it, and everyone on the account is emailed when details change.
            </p>
            {items.map((item) => {
              const s = item.bankDetails;
              return (
                <Card
                  key={`${item.distributionId}:${item.entityId}`}
                  title={`${item.fundName}: ${formatCents(item.amountCents)}`}
                  description={`${item.entityName} · distribution dated ${formatDate(item.distributionDate)}`}
                  actions={
                    <Button
                      variant={s.state === "needed" ? "primary" : "secondary"}
                      onClick={() => setEditing(item)}
                    >
                      {s.state === "needed" ? "Confirm bank details" : "Change"}
                    </Button>
                  }
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <BankDetailsStatusPill status={s} />
                    {s.state === "confirmed" ? (
                      <>
                        <span>
                          {accountLabel(s)} · routing {s.routingNumber}
                        </span>
                        <AccountChangeBadge status={s} />
                      </>
                    ) : null}
                  </div>
                  {isOnHold(s) ? (
                    <p className="mt-2 text-sm text-fg-muted">
                      This account is new, so it can&apos;t be paid until the hold ends. If you didn&apos;t
                      enter it, change it now and contact the sponsor by phone.
                    </p>
                  ) : null}
                </Card>
              );
            })}
            {editing ? (
              <ConfirmBankDialog
                item={editing}
                onClose={() => setEditing(null)}
                onDone={() => query.reload()}
              />
            ) : null}
          </div>
        )
      }
    </QueryView>
  );
}
