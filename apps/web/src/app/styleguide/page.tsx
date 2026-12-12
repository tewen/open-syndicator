// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ProductMark } from "@/components/shell/Logo";
import {
  ActionMenuDemo,
  ButtonDemos,
  ModalDemos,
  MoneyDemo,
  StepperDemo,
  TabsDemo,
  ToastDemo,
} from "@/components/styleguide/InteractiveDemos";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Badge, StatusPill } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { QrCode } from "@/components/ui/QrCode";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { LoadingRegion, Skeleton, SkeletonText } from "@/components/ui/Skeleton";
import { StatTile } from "@/components/ui/StatTile";
import { Textarea } from "@/components/ui/Textarea";
import { brandingStyle, resolveBranding } from "@/lib/branding";
import { formatCents } from "@/lib/money";

export const metadata: Metadata = { title: "Styleguide" };

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="scroll-mt-6 border-t border-border py-8 first:border-t-0"
    >
      <h2 id={`${id}-title`} className="text-xl font-semibold tracking-tight">
        {title}
      </h2>
      {description ? (
        <p className="mt-1 mb-5 max-w-2xl text-fg-muted">{description}</p>
      ) : (
        <div className="mb-5" />
      )}
      {children}
    </section>
  );
}

const swatches = [
  ["bg", "bg-bg"],
  ["surface", "bg-surface"],
  ["surface-2", "bg-surface-2"],
  ["border", "bg-border"],
  ["border-strong", "bg-border-strong"],
  ["fg", "bg-fg"],
  ["fg-muted", "bg-fg-muted"],
  ["brand", "bg-brand"],
  ["brand-soft", "bg-brand-soft"],
  ["success", "bg-success"],
  ["warning", "bg-warning"],
  ["danger", "bg-danger"],
  ["info", "bg-info"],
  ["focus", "bg-focus"],
] as const;

interface DemoPosition {
  id: string;
  investor: string;
  fund: string;
  status: "funded" | "pending" | "overdue";
  committedCents: string;
  fundedCents: string;
}

const positions: DemoPosition[] = [
  {
    id: "1",
    investor: "Jordan Ellis",
    fund: "Maple Court Apartments",
    status: "funded",
    committedCents: "10000000",
    fundedCents: "10000000",
  },
  {
    id: "2",
    investor: "Riverside Family Trust",
    fund: "Harbor Industrial Fund I",
    status: "pending",
    committedCents: "25000000",
    fundedCents: "12500000",
  },
  {
    id: "3",
    investor: "Priya Raman",
    fund: "Maple Court Apartments",
    status: "overdue",
    committedCents: "5000000",
    fundedCents: "0",
  },
  {
    id: "4",
    investor: "Westbrook Holdings LLC",
    fund: "Cedar Ridge Self Storage",
    status: "funded",
    committedCents: "123456789",
    fundedCents: "123456789",
  },
];

const statusPill = {
  funded: <StatusPill tone="success">Funded</StatusPill>,
  pending: <StatusPill tone="info">Partially funded</StatusPill>,
  overdue: <StatusPill tone="danger">Overdue</StatusPill>,
};

const columns: Column<DemoPosition>[] = [
  { id: "investor", header: "Investor", primary: true, cell: (r) => r.investor },
  { id: "fund", header: "Fund", cell: (r) => r.fund },
  { id: "status", header: "Status", cell: (r) => statusPill[r.status] },
  { id: "committed", header: "Committed", numeric: true, cell: (r) => formatCents(r.committedCents) },
  { id: "funded", header: "Funded", numeric: true, cell: (r) => formatCents(r.fundedCents) },
];

const sampleTenant = resolveBranding({ primaryColor: "#6b3fa0" }, "Example Capital Partners");
const lightTenant = resolveBranding({ primaryColor: "#f2c14e" }, "Sunrise Equity");

export default function StyleguidePage() {
  return (
    <div className="min-h-dvh">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-4 sm:px-6">
          <ProductMark />
          <span className="font-semibold tracking-tight">Open Syndicator</span>
          <Badge className="ml-auto">Design system</Badge>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-5xl px-4 pt-8 pb-24 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">Styleguide</h1>
        <p className="mt-2 max-w-2xl text-fg-muted">
          Every shared component in one place. Used for visual review and automated accessibility tests.
          Resize to 360px to see the mobile variants.
        </p>

        <Section
          id="tokens"
          title="Color tokens"
          description="Light and dark values switch with the system color scheme."
        >
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {swatches.map(([name, cls]) => (
              <li key={name} className="rounded-lg border border-border bg-surface p-2">
                <span className={`block h-10 rounded-md border border-border ${cls}`} aria-hidden="true" />
                <span className="mt-1.5 block font-mono text-xs text-fg-muted">{name}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          id="type"
          title="Typography"
          description="System fonts for legibility; figures use tabular numerals."
        >
          <div className="flex flex-col gap-2">
            <p className="text-3xl font-semibold tracking-tight">Page title</p>
            <p className="text-xl font-semibold">Section heading</p>
            <p className="text-base">Body text for descriptions, notes and form labels.</p>
            <p className="text-sm text-fg-muted">Secondary text for hints and metadata.</p>
            <p className="num text-2xl font-semibold">{formatCents("123456789")}</p>
            <p className="num text-2xl font-semibold">{formatCents("1111111")}</p>
          </div>
        </Section>

        <Section
          id="buttons"
          title="Buttons"
          description="All variants meet the 44 by 44 pixel touch target."
        >
          <ButtonDemos />
        </Section>

        <Section
          id="forms"
          title="Form fields"
          description="Every control has a visible label, optional hint and error text."
        >
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <Input label="Full name" hint="As it appears on government ID." autoComplete="name" />
            <Input
              label="Email"
              type="email"
              defaultValue="not-an-email"
              error="Enter a valid email address."
            />
            <Select
              label="Entity type"
              placeholder="Choose one"
              options={[
                { value: "individual", label: "Individual" },
                { value: "joint", label: "Joint" },
                { value: "llc", label: "LLC" },
                { value: "trust", label: "Trust" },
                { value: "ira", label: "IRA" },
              ]}
            />
            <Input label="Phone" type="tel" optional autoComplete="tel" />
            <Textarea
              label="Relationship notes"
              hint="How and when the relationship began."
              className="md:col-span-2"
            />
            <Input label="Disabled field" disabled defaultValue="Locked after signing" />
            <div className="flex flex-col">
              <Checkbox label="Send investor updates by email" defaultChecked />
              <Checkbox label="I am an accredited investor" error="Confirm accreditation to continue." />
            </div>
          </div>
        </Section>

        <Section
          id="money"
          title="Money input"
          description="Type dollars; the component emits integer cents as a string. Display formatting uses string math only."
        >
          <div className="max-w-sm">
            <MoneyDemo />
          </div>
        </Section>

        <Section
          id="badges"
          title="Badges and status pills"
          description="Status always pairs color with text."
        >
          <div className="flex flex-wrap gap-2">
            <Badge>Neutral</Badge>
            <Badge tone="brand">Brand</Badge>
            <Badge tone="info">506(c)</Badge>
            <Badge tone="success">Accredited</Badge>
            <Badge tone="warning">Expiring</Badge>
            <Badge tone="danger">Rejected</Badge>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusPill>Draft</StatusPill>
            <StatusPill tone="info">In review</StatusPill>
            <StatusPill tone="success">Funded</StatusPill>
            <StatusPill tone="warning">Awaiting signature</StatusPill>
            <StatusPill tone="danger">Overdue</StatusPill>
          </div>
        </Section>

        <Section
          id="stats"
          title="Stat tiles"
          description="Dashboard figures with a label and optional sublabel."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label="Capital raised"
              value={formatCents("1845000000")}
              sublabel="Across 4 offerings"
            />
            <StatTile
              label="Committed, not funded"
              value={formatCents("212500000")}
              sublabel="3 investors overdue"
              sublabelTone="danger"
            />
            <StatTile
              label="Distributions YTD"
              value={formatCents("98765432")}
              sublabel="Up from last year"
              sublabelTone="success"
            />
            <StatTile label="Investors" value="128" sublabel="12 new this quarter" />
          </div>
        </Section>

        <Section id="cards" title="Cards">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card
              title="Maple Court Apartments"
              description="Multifamily · 506(b)"
              headingLevel={3}
              actions={
                <ActionMenu
                  label="Maple Court Apartments actions"
                  items={[
                    { id: "view", label: "View offering", href: "/styleguide#cards" },
                    { id: "docs", label: "Open documents", href: "/styleguide#cards" },
                  ]}
                />
              }
              footer={<span className="text-sm text-fg-muted">Updated 2 days ago</span>}
            >
              <p className="text-fg-muted">
                Target raise {formatCents("1500000000", { wholeDollars: true })}.
              </p>
            </Card>
            <Card title="Card without footer" headingLevel={3}>
              <p className="text-fg-muted">Cards group related content on a raised surface.</p>
            </Card>
          </div>
        </Section>

        <Section
          id="table"
          title="Responsive table"
          description="A table at 768px and wider; stacked cards below, titled by the primary column."
        >
          <ResponsiveTable
            caption="Investor positions"
            columns={columns}
            rows={positions}
            rowKey={(r) => r.id}
            rowActions={(r) => (
              <ActionMenu
                label={`Actions for ${r.investor}`}
                items={[
                  { id: "view", label: "View investor", href: "/styleguide#table" },
                  { id: "statement", label: "Download statement", href: "/styleguide#table" },
                ]}
              />
            )}
          />
        </Section>

        <Section id="empty" title="Empty state">
          <EmptyState
            headingLevel={3}
            title="No capital calls yet"
            description="When you call capital from a fund, the call and its funding status will appear here."
            action={<Button>Create capital call</Button>}
          />
        </Section>

        <Section
          id="skeleton"
          title="Skeleton"
          description="Decorative loading placeholders with a hidden status message."
        >
          <LoadingRegion label="Loading example" className="flex max-w-md flex-col gap-3">
            <Skeleton className="h-6 w-1/2" />
            <SkeletonText lines={3} />
            <Skeleton className="h-24 w-full rounded-xl" />
          </LoadingRegion>
        </Section>

        <Section id="tabs" title="Tabs" description="Arrow keys move between tabs.">
          <TabsDemo />
        </Section>

        <Section
          id="dialogs"
          title="Dialog and bottom sheet"
          description="Focus is trapped, Esc closes, and focus returns to the trigger."
        >
          <ModalDemos />
        </Section>

        <Section id="menu" title="Action menu">
          <ActionMenuDemo />
        </Section>

        <Section
          id="toast"
          title="Toast"
          description="Errors stay until dismissed; other messages dismiss after a few seconds."
        >
          <ToastDemo />
        </Section>

        <Section
          id="stepper"
          title="Stepper"
          description="Guided multi-step form with progress and per-step validation."
        >
          <Card>
            <StepperDemo />
          </Card>
        </Section>

        <Section
          id="branding"
          title="Tenant branding"
          description="Tenants can set a primary color and logo URL only. Values are validated and applied as CSS custom properties."
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[sampleTenant, lightTenant].map((b) => (
              <div
                key={b.name}
                data-branded=""
                style={brandingStyle(b)}
                className="rounded-xl border border-border bg-surface p-4"
              >
                <div className="flex items-center gap-2.5">
                  <ProductMark />
                  <span className="font-semibold">{b.name}</span>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button>Primary action</Button>
                  <Badge tone="brand">Brand badge</Badge>
                  <a href="#branding" className="inline-flex min-h-tap items-center">
                    Brand link
                  </a>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          id="qr"
          title="QR code"
          description="Used for authenticator app enrollment. Generated in the browser with no dependency."
        >
          <QrCode
            value="otpauth://totp/Open%20Syndicator:demo%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Open%20Syndicator"
            label="Example QR code"
            size={160}
          />
        </Section>
      </main>
    </div>
  );
}
