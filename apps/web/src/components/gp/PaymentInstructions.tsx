// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { CHECK_FIELDS, WIRE_FIELDS } from "@/components/payments/fundingFields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { offeringsApi, type FundingInstructions, type Offering } from "@/lib/api";

const filled = (v: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(v)
      .map(([k, x]) => [k, x.trim()] as const)
      .filter(([, x]) => x),
  );

function EditDialog({
  offering,
  onClose,
  onSaved,
}: {
  offering: Offering;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [wire, setWire] = useState<Record<string, string>>(offering.fundingInstructions?.wire ?? {});
  const [check, setCheck] = useState<Record<string, string>>(offering.fundingInstructions?.check ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Payment instructions"
      description="Investors see these with each capital call. You'll be asked to confirm it's you, and every admin is emailed about the change."
      confirmLabel="Save instructions"
      validate={() => {
        const e: Record<string, string> = {};
        const w = filled(wire);
        const c = filled(check);
        // Half-filled wire details are worse than none.
        if (Object.keys(w).length) {
          if (!w.bankName) e.bankName = "Enter the bank's name.";
          if (!w.accountName) e.accountName = "Enter the name on the account.";
          if (!/^\d{9}$/.test(w.routingNumber ?? "")) e.routingNumber = "Routing numbers are 9 digits.";
          if (!/^\d{4,17}$/.test(w.accountNumber ?? ""))
            e.accountNumber = "Account numbers are 4 to 17 digits.";
        }
        if (Object.keys(c).length) {
          if (!c.payableTo) e.payableTo = "Enter who checks are payable to.";
          if (!c.mailTo) e.mailTo = "Enter where to mail checks.";
        }
        setErrors(e);
        return !Object.keys(e).length;
      }}
      onConfirm={async () => {
        const w = filled(wire);
        const c = filled(check);
        const body: FundingInstructions = {
          ...(Object.keys(w).length ? { wire: w } : {}),
          ...(Object.keys(c).length ? { check: c } : {}),
          ...(offering.fundingInstructions?.achEnabled ? { achEnabled: true } : {}),
        };
        await offeringsApi.setFundingInstructions(offering.id, body);
        toast.show({ title: "Payment instructions saved", tone: "success" });
        onSaved();
      }}
    >
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 font-semibold">Wire</legend>
        {WIRE_FIELDS.map((f) => (
          <Input
            key={f.key}
            label={f.label}
            optional={f.key === "reference"}
            hint={f.key === "reference" ? "What investors should put in the wire's memo." : undefined}
            inputMode={f.key.endsWith("Number") ? "numeric" : undefined}
            autoComplete="off"
            maxLength={200}
            value={wire[f.key] ?? ""}
            onChange={(e) => setWire({ ...wire, [f.key]: e.target.value })}
            error={errors[f.key]}
          />
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 font-semibold">Check</legend>
        {CHECK_FIELDS.map((f) => (
          <Input
            key={f.key}
            label={f.label}
            optional={f.key === "memo"}
            autoComplete="off"
            maxLength={200}
            value={check[f.key] ?? ""}
            onChange={(e) => setCheck({ ...check, [f.key]: e.target.value })}
            error={errors[f.key]}
          />
        ))}
      </fieldset>
    </ConfirmDialog>
  );
}

export function PaymentInstructions({ offering, onSaved }: { offering: Offering; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const { wire, check } = offering.fundingInstructions ?? {};
  const has = !!wire || !!check;
  return (
    <Card
      title="Payment instructions"
      description="How investors in this offering pay their capital calls."
      actions={
        <Button variant="secondary" onClick={() => setEditing(true)}>
          {has ? "Change" : "Add"}
        </Button>
      }
    >
      {has ? (
        <ul className="flex flex-col gap-1">
          {wire ? (
            <li>
              Wire to {wire.bankName ?? "your bank"}
              {wire.accountNumber ? `, account ending ${wire.accountNumber.slice(-4)}` : ""}
            </li>
          ) : null}
          {check ? <li>Check payable to {check.payableTo ?? "your organization"}</li> : null}
        </ul>
      ) : (
        <p className="text-fg-muted">
          None yet. Add them before you activate a capital call; without them, investors are told to contact
          you.
        </p>
      )}
      {editing ? (
        <EditDialog offering={offering} onClose={() => setEditing(false)} onSaved={onSaved} />
      ) : null}
    </Card>
  );
}
