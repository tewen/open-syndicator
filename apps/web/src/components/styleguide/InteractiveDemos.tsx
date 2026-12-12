// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRef, useState } from "react";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { BottomSheet, Dialog } from "@/components/ui/Modal";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { Select } from "@/components/ui/Select";
import { Stepper } from "@/components/ui/Stepper";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { compareCents, formatCents } from "@/lib/money";

export function ButtonDemos() {
  const [loading, setLoading] = useState(false);
  return (
    <div className="flex flex-wrap gap-3">
      <Button>Primary</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="danger">Delete</Button>
      <Button disabled>Disabled</Button>
      <Button
        loading={loading}
        loadingLabel="Saving"
        onClick={() => {
          setLoading(true);
          window.setTimeout(() => setLoading(false), 1500);
        }}
      >
        {loading ? "Saving" : "Click to load"}
      </Button>
      <Button size="lg">Large</Button>
    </div>
  );
}

export function MoneyDemo() {
  const [cents, setCents] = useState<string | null>("125000");
  return (
    <div className="flex flex-col gap-2">
      <MoneyInput
        label="Commitment amount"
        hint="Minimum investment is $25,000.00"
        valueCents={cents ?? undefined}
        onChangeCents={setCents}
        name="amountCents"
      />
      <p className="text-sm text-fg-muted">
        Emitted value:{" "}
        <code className="num rounded bg-surface-2 px-1.5 py-0.5 font-mono">
          {cents === null ? "invalid" : cents === "" ? '""' : `"${cents}"`}
        </code>
        {cents ? (
          <>
            {" "}
            → <span className="num font-medium text-fg">{formatCents(cents)}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}

export function ModalDemos() {
  const [dialog, setDialog] = useState(false);
  const [sheet, setSheet] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap gap-3">
      <Button variant="secondary" onClick={() => setDialog(true)}>
        Open dialog
      </Button>
      <Button variant="secondary" onClick={() => setSheet(true)}>
        Open bottom sheet
      </Button>
      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="Rename offering"
        description="The new name is shown to investors in the portal."
        initialFocusRef={nameRef}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <Button onClick={() => setDialog(false)}>Save</Button>
          </>
        }
      >
        <Input ref={nameRef} label="Offering name" defaultValue="Maple Court Apartments" />
      </Dialog>
      <BottomSheet open={sheet} onClose={() => setSheet(false)} title="Filters">
        <div className="flex flex-col gap-4">
          <Select
            label="Status"
            options={[
              { value: "all", label: "All" },
              { value: "open", label: "Open" },
            ]}
          />
          <Checkbox label="Only show accredited investors" />
          <Button block onClick={() => setSheet(false)}>
            Apply
          </Button>
        </div>
      </BottomSheet>
    </div>
  );
}

export function ActionMenuDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ActionMenu
        label="Offering actions"
        showLabel
        align="start"
        items={[
          { id: "edit", label: "Edit details", onSelect: () => toast.show({ title: "Edit selected" }) },
          { id: "dup", label: "Duplicate", onSelect: () => toast.show({ title: "Duplicate selected" }) },
          { id: "archive", label: "Archive", disabled: true },
          {
            id: "delete",
            label: "Delete",
            tone: "danger",
            onSelect: () => toast.show({ title: "Delete selected", tone: "danger" }),
          },
        ]}
      />
      <span className="text-sm text-fg-muted">A dropdown at 768px and wider; a bottom sheet below.</span>
    </div>
  );
}

export function TabsDemo() {
  return (
    <Tabs
      label="Investor record"
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: <p className="text-fg-muted">Contact details and relationship notes.</p>,
        },
        {
          id: "positions",
          label: "Positions",
          count: 3,
          content: <p className="text-fg-muted">Funded positions across funds.</p>,
        },
        {
          id: "documents",
          label: "Documents",
          count: 12,
          content: <p className="text-fg-muted">Documents shared with this investor.</p>,
        },
        {
          id: "activity",
          label: "Activity",
          content: <p className="text-fg-muted">Emails, signatures and portal visits.</p>,
        },
      ]}
    />
  );
}

export function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-3">
      <Button variant="secondary" onClick={() => toast.show({ title: "Changes saved", tone: "success" })}>
        Success toast
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          toast.show({ title: "Update sent", description: "Investors will receive it by email." })
        }
      >
        Info toast
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          toast.show({
            title: "Payment file not generated",
            description: "Two investors are missing bank details.",
            tone: "danger",
          })
        }
      >
        Error toast
      </Button>
    </div>
  );
}

export function StepperDemo() {
  const toast = useToast();
  const [name, setName] = useState("");
  const [amount, setAmount] = useState<string | null>("");
  const [agree, setAgree] = useState(false);
  return (
    <Stepper
      label="Example subscription"
      completeLabel="Submit"
      onComplete={() => {
        toast.show({ title: "Subscription submitted", tone: "success" });
      }}
      steps={[
        {
          id: "investor",
          title: "Investor details",
          description: "Who is investing?",
          validate: () => (name.trim() ? true : { name: "Enter the investor's legal name." }),
          content: ({ fieldErrors }) => (
            <Input
              label="Legal name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={fieldErrors.name}
              autoComplete="name"
            />
          ),
        },
        {
          id: "amount",
          title: "Amount",
          description: "How much would you like to invest?",
          validate: () => {
            if (amount === null) return { amount: "Enter a dollar amount, for example 50,000.00" };
            if (amount === "" || compareCents(amount, "2500000") < 0)
              return { amount: "The minimum investment is $25,000.00." };
            return true;
          },
          content: ({ fieldErrors }) => (
            <MoneyInput
              label="Investment amount"
              valueCents={amount ?? undefined}
              onChangeCents={setAmount}
              error={fieldErrors.amount}
            />
          ),
        },
        {
          id: "review",
          title: "Review",
          description: "Confirm the details before signing.",
          validate: () => (agree ? true : "Confirm the details are correct to continue."),
          content: (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[0.9375rem]">
                <dt className="text-fg-muted">Investor</dt>
                <dd>{name || "—"}</dd>
                <dt className="text-fg-muted">Amount</dt>
                <dd className="num">{amount ? formatCents(amount) : "—"}</dd>
              </dl>
              <Checkbox
                label="I confirm these details are correct"
                checked={agree}
                onChange={(e) => setAgree(e.target.checked)}
              />
            </>
          ),
        },
      ]}
    />
  );
}
