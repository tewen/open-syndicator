// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { QueryView } from "@/components/data/QueryView";
import { Logo } from "@/components/shell/Logo";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { Select } from "@/components/ui/Select";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import {
  errorMessage,
  isApiError,
  settingsApi,
  type GpRole,
  type NachaSettings,
  type OrganizationSettings,
  type TeamInvitation,
  type TeamMember,
} from "@/lib/api";
import {
  DEFAULT_BRANDING,
  brandingStyle,
  contrastRatio,
  normalizeHex,
  onBrandColor,
  sanitizeLogoUrl,
} from "@/lib/branding";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useQuery } from "@/lib/use-query";
import { NACHA_FIELDS } from "./nacha";

const ROLE_LABEL: Record<GpRole, string> = {
  gp_admin: "Admin",
  gp_staff: "Staff",
  gp_readonly: "Read-only",
};
const ROLE_HELP: Record<GpRole, string> = {
  gp_admin: "Everything, including the team, safeguards, bank details and authorizing payments.",
  gp_staff: "Day-to-day work: investors, funds, calls, distributions and documents. Can't move money.",
  gp_readonly: "Can view everything except full tax IDs. Can't change anything.",
};
const ROLE_OPTIONS = (Object.keys(ROLE_LABEL) as GpRole[]).map((r) => ({ value: r, label: ROLE_LABEL[r] }));

function failed(err: unknown): string | null {
  return isApiError(err) && err.redirecting ? null : errorMessage(err);
}

// ---------------------------------------------------------------------------------------------
// Organization and branding

function OrganizationSection({ org, canEdit }: { org: OrganizationSettings; canEdit: boolean }) {
  const toast = useToast();
  const { refresh } = useSession();
  const [name, setName] = useState(org.name);
  const [color, setColor] = useState(org.branding.primaryColor ?? "");
  const [logoUrl, setLogoUrl] = useState(org.branding.logoUrl ?? "");
  const [logoBroken, setLogoBroken] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const hex = normalizeHex(color);
  const safeLogo = sanitizeLogoUrl(logoUrl);
  useEffect(() => setLogoBroken(false), [safeLogo]);
  const preview = {
    name: name.trim() || org.name,
    primaryColor: hex ?? DEFAULT_BRANDING.primaryColor,
    logoUrl: safeLogo && !logoBroken ? safeLogo : null,
  };
  const onBrand = onBrandColor(preview.primaryColor);
  const buttonContrast = contrastRatio(preview.primaryColor, onBrand);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "Enter your organization's name.";
    if (color.trim() && !hex) next.color = "Use a hex color such as #1d5b85.";
    if (logoUrl.trim() && !logoUrl.trim().startsWith("https://")) next.logoUrl = "Use an https:// address.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    setFormError(null);
    try {
      await settingsApi.updateOrganization({
        name: name.trim(),
        branding: { primaryColor: hex, logoUrl: logoUrl.trim() || null },
      });
      refresh();
      toast.show({ title: "Organization updated", tone: "success" });
    } catch (err) {
      setFormError(failed(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card title="Organization and branding" description="How your firm appears to your team and investors.">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {formError ? <FormAlert>{formError}</FormAlert> : null}
          <Input
            label="Organization name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={errors.name}
            maxLength={200}
            disabled={!canEdit}
            required
          />
          <div className="flex items-end gap-3">
            <Input
              label="Brand color"
              hint="A hex color. Text on buttons switches between white and dark to stay readable."
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder={DEFAULT_BRANDING.primaryColor}
              error={errors.color}
              maxLength={7}
              disabled={!canEdit}
              className="flex-1"
            />
            <label className="mb-1 inline-flex min-h-tap items-center">
              <span className="sr-only">Pick a brand color</span>
              <input
                type="color"
                value={preview.primaryColor}
                onChange={(e) => setColor(e.target.value)}
                disabled={!canEdit}
                className="size-11 cursor-pointer rounded-md border border-border bg-surface p-1"
              />
            </label>
          </div>
          <Input
            label="Logo URL"
            hint="An https:// link to a PNG or SVG, ideally about 160 × 32 pixels on a transparent background. Leave empty to show your name."
            value={logoUrl}
            onChange={(e) => setLogoUrl(e.target.value)}
            placeholder="https://"
            type="url"
            inputMode="url"
            error={errors.logoUrl ?? (safeLogo && logoBroken ? "This image couldn't be loaded." : undefined)}
            maxLength={2000}
            disabled={!canEdit}
          />
          {canEdit ? (
            <div>
              <Button type="submit" loading={saving} loadingLabel="Saving…">
                Save
              </Button>
            </div>
          ) : (
            <p className="text-sm text-fg-muted">Only admins can change these settings.</p>
          )}
        </form>
      </Card>

      <Card
        title="Preview"
        headingLevel={3}
        description="Updates as you type. Nothing changes until you save."
      >
        <div data-branded="" style={brandingStyle(preview)} className="flex flex-col gap-4">
          <div className="flex min-h-14 items-center rounded-lg border border-border bg-surface px-4">
            <Logo branding={preview} />
            {safeLogo ? (
              // Hidden probe so a broken URL is reported instead of showing a broken image.
              <img
                src={safeLogo}
                alt=""
                hidden
                onError={() => setLogoBroken(true)}
                onLoad={() => setLogoBroken(false)}
              />
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" tabIndex={-1}>
              Primary action
            </Button>
            <Button type="button" variant="secondary" tabIndex={-1}>
              Secondary
            </Button>
          </div>
          <p className="text-sm">
            <span className="font-medium text-brand-text underline">A link in your brand color</span>
          </p>
          <p className="text-xs text-fg-muted">
            Button text contrast {buttonContrast.toFixed(1)}:1
            {buttonContrast < 4.5
              ? " (below the 4.5:1 accessibility guideline; try a darker or lighter color)"
              : ""}
          </p>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Team

function InviteForm({ onInvited }: { onInvited: () => void }) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<GpRole>("gp_staff");
  const [error, setError] = useState<string>();
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("Enter a valid email address.");
    setError(undefined);
    setFormError(null);
    setBusy(true);
    try {
      await settingsApi.invite({ email: email.trim(), role });
      toast.show({ title: "Invitation sent", description: email.trim(), tone: "success" });
      setEmail("");
      onInvited();
    } catch (err) {
      setFormError(failed(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_12rem_auto] md:items-end">
        <Input
          label="Email"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={error}
        />
        <Select
          label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value as GpRole)}
          options={ROLE_OPTIONS}
        />
        <Button type="submit" loading={busy} loadingLabel="Sending…" className="md:mb-0.5">
          Send invitation
        </Button>
      </div>
      <p className="text-sm text-fg-muted">{ROLE_HELP[role]}</p>
    </form>
  );
}

type PendingChange =
  | { kind: "role"; member: TeamMember; role: GpRole }
  | { kind: "disable" | "enable"; member: TeamMember }
  | { kind: "revoke"; invitation: TeamInvitation };

function TeamSection({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const { me } = useSession();
  const team = useQuery((s) => settingsApi.team(s), []);
  const [pending, setPending] = useState<PendingChange | null>(null);

  const memberName = (m: TeamMember) => m.displayName || m.email;
  const isSelf = (m: TeamMember) => m.userId === me?.user.id;

  const memberColumns: Column<TeamMember>[] = [
    {
      id: "name",
      header: "Member",
      primary: true,
      cell: (m) => (
        <span className="flex flex-col">
          <span className="font-medium">
            {memberName(m)}
            {isSelf(m) ? <span className="text-fg-muted"> (you)</span> : null}
          </span>
          {m.displayName ? <span className="text-sm text-fg-muted">{m.email}</span> : null}
        </span>
      ),
    },
    {
      id: "role",
      header: "Role",
      cell: (m) =>
        canManage && !isSelf(m) && !m.disabledAt ? (
          <Select
            label={`Role for ${memberName(m)}`}
            hideLabel
            value={m.role}
            onChange={(e) => setPending({ kind: "role", member: m, role: e.target.value as GpRole })}
            options={ROLE_OPTIONS}
          />
        ) : (
          ROLE_LABEL[m.role]
        ),
    },
    {
      id: "status",
      header: "Status",
      cell: (m) =>
        m.disabledAt ? (
          <Badge tone="neutral">Disabled</Badge>
        ) : m.mfaEnrolled ? (
          <Badge tone="success">Active</Badge>
        ) : (
          <Badge tone="warning">Needs 2-step setup</Badge>
        ),
    },
    { id: "since", header: "Joined", cell: (m) => formatDate(m.createdAt) },
  ];
  const inviteColumns: Column<TeamInvitation>[] = [
    { id: "email", header: "Email", primary: true, cell: (i) => i.email },
    { id: "role", header: "Role", cell: (i) => ROLE_LABEL[i.role] },
    { id: "expires", header: "Expires", cell: (i) => formatDate(i.expiresAt) },
  ];

  const confirmText = (p: PendingChange) => {
    switch (p.kind) {
      case "role":
        return {
          title: `Make ${memberName(p.member)} ${ROLE_LABEL[p.role].toLowerCase()}?`,
          description: ROLE_HELP[p.role],
          confirm: "Change role",
        };
      case "disable":
        return {
          title: `Disable ${memberName(p.member)}?`,
          description:
            "They're signed out right away and can't sign in to this organization until re-enabled.",
          confirm: "Disable",
        };
      case "enable":
        return {
          title: `Re-enable ${memberName(p.member)}?`,
          description: "They can sign in again with their existing role.",
          confirm: "Re-enable",
        };
      case "revoke":
        return {
          title: `Revoke the invitation to ${p.invitation.email}?`,
          description: "The link in their email stops working. You can invite them again later.",
          confirm: "Revoke",
        };
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {canManage ? (
        <Card title="Invite a team member" description="They'll get an email to create their login.">
          <InviteForm onInvited={team.reload} />
        </Card>
      ) : null}
      <QueryView query={team} what="Team">
        {(d) => (
          <div className="flex flex-col gap-6">
            <ResponsiveTable
              caption="Team members"
              captionVisible
              columns={memberColumns}
              rows={d.members}
              rowKey={(m) => m.id}
              rowActions={(m) =>
                canManage && !isSelf(m) ? (
                  <Button
                    variant="secondary"
                    onClick={() => setPending({ kind: m.disabledAt ? "enable" : "disable", member: m })}
                  >
                    {m.disabledAt ? "Re-enable" : "Disable"}
                  </Button>
                ) : null
              }
            />
            {d.invitations.length ? (
              <ResponsiveTable
                caption="Pending invitations"
                captionVisible
                columns={inviteColumns}
                rows={d.invitations}
                rowKey={(i) => i.id}
                rowActions={(i) =>
                  canManage ? (
                    <Button variant="secondary" onClick={() => setPending({ kind: "revoke", invitation: i })}>
                      Revoke
                    </Button>
                  ) : null
                }
              />
            ) : null}
          </div>
        )}
      </QueryView>
      {pending ? (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          title={confirmText(pending).title}
          description={confirmText(pending).description}
          confirmLabel={confirmText(pending).confirm}
          variant={pending.kind === "disable" || pending.kind === "revoke" ? "danger" : "primary"}
          onConfirm={async () => {
            if (pending.kind === "role")
              await settingsApi.updateMember(pending.member.id, { role: pending.role });
            else if (pending.kind === "revoke") await settingsApi.revokeInvitation(pending.invitation.id);
            else await settingsApi.updateMember(pending.member.id, { disabled: pending.kind === "disable" });
            toast.show({ title: confirmText(pending).confirm + " done", tone: "success" });
            team.reload();
          }}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Safeguards

function SafeguardsSection({ org, canEdit }: { org: OrganizationSettings; canEdit: boolean }) {
  const toast = useToast();
  const [values, setValues] = useState({
    dualControlDistributions: org.dualControlDistributions,
    requireDocumentReview: org.requireDocumentReview,
  });
  const [confirming, setConfirming] = useState(false);
  // Compare against what was last saved, not the page's initial load.
  const [saved, setSaved] = useState(org);
  const changed =
    values.dualControlDistributions !== saved.dualControlDistributions ||
    values.requireDocumentReview !== saved.requireDocumentReview;
  const weakening =
    (!values.dualControlDistributions && saved.dualControlDistributions) ||
    (!values.requireDocumentReview && saved.requireDocumentReview);

  const save = async () => {
    const { organization } = await settingsApi.updateSafeguards(values);
    setSaved(organization);
    toast.show({ title: "Safeguards updated", tone: "success" });
  };

  return (
    <Card
      title="Safeguards"
      description="Checks that protect money and investor documents. Changing them asks for your authenticator or passkey."
    >
      <div className="flex flex-col gap-4">
        <Checkbox
          label="Two people must approve each distribution"
          hint="The person who drafts or confirms a distribution can't also authorize payment. Strongly recommended; turn it off only if you're the only admin."
          checked={values.dualControlDistributions}
          onChange={(e) => setValues((v) => ({ ...v, dualControlDistributions: e.target.checked }))}
          disabled={!canEdit}
        />
        <Checkbox
          label="Review documents before investors can see them"
          hint="Uploaded documents stay hidden from investors until an admin approves them."
          checked={values.requireDocumentReview}
          onChange={(e) => setValues((v) => ({ ...v, requireDocumentReview: e.target.checked }))}
          disabled={!canEdit}
        />
        {canEdit ? (
          <div>
            <Button disabled={!changed} onClick={() => (weakening ? setConfirming(true) : void save())}>
              Save safeguards
            </Button>
          </div>
        ) : (
          <p className="text-sm text-fg-muted">Only admins can change safeguards.</p>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Turn off a safeguard?"
        description="This removes a check that helps prevent mistakes and fraud. The change is recorded in the audit log."
        confirmLabel="Turn off"
        variant="danger"
        onConfirm={save}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Bank file (NACHA) details

function BankFileSection({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const saved = useQuery((s) => settingsApi.nacha(s), []);
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (saved.status === "ready" && form === null)
      setForm({ secCode: "PPD", ...((saved.data.settings ?? {}) as unknown as Record<string, string>) });
  }, [saved.status, saved.data, form]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const next: Record<string, string> = {};
    for (const f of NACHA_FIELDS) {
      const v = (form[f.key] ?? "").trim();
      if (!v) next[f.key] = "Required.";
      else if (f.pattern && !f.pattern.test(v)) next[f.key] = "Check the format.";
      else if (f.max && v.length > f.max) next[f.key] = `Use ${f.max} characters or fewer.`;
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setFormError(null);
    try {
      const body = Object.fromEntries(NACHA_FIELDS.map((f) => [f.key, (form[f.key] ?? "").trim()]));
      await settingsApi.saveNacha({
        ...body,
        secCode: form.secCode === "CCD" ? "CCD" : "PPD",
      } as NachaSettings);
      toast.show({ title: "Bank file details saved", tone: "success" });
    } catch (err) {
      setFormError(failed(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="ACH bank file details"
      description="From your bank's ACH origination agreement. Used for every NACHA file you export. Saving asks for your authenticator or passkey."
    >
      <QueryView query={saved} what="Bank file details">
        {() =>
          form ? (
            <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
              {formError ? <FormAlert>{formError}</FormAlert> : null}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {NACHA_FIELDS.map((f) => (
                  <Input
                    key={f.key}
                    label={f.label}
                    hint={f.hint}
                    value={form[f.key] ?? ""}
                    onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                    error={errors[f.key]}
                    maxLength={f.max ?? 9}
                    disabled={!canEdit}
                    autoComplete="off"
                  />
                ))}
                <Select
                  label="Entry class"
                  hint="PPD for payments to individuals, CCD for payments to companies."
                  value={form.secCode ?? "PPD"}
                  onChange={(e) => setForm({ ...form, secCode: e.target.value })}
                  options={[
                    { value: "PPD", label: "PPD (individuals)" },
                    { value: "CCD", label: "CCD (companies)" },
                  ]}
                  disabled={!canEdit}
                />
              </div>
              {canEdit ? (
                <div>
                  <Button type="submit" loading={busy} loadingLabel="Saving…">
                    Save bank file details
                  </Button>
                </div>
              ) : null}
            </form>
          ) : null
        }
      </QueryView>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------

export function SettingsPage() {
  const { activeMembership } = useSession();
  const isAdmin = activeMembership?.role === "gp_admin";
  const org = useQuery((s) => settingsApi.organization(s), []);
  return (
    <QueryView query={org} what="Settings">
      {({ organization }) => (
        <Tabs
          label="Settings"
          tabs={[
            {
              id: "organization",
              label: "Organization",
              content: <OrganizationSection org={organization} canEdit={isAdmin} />,
            },
            { id: "team", label: "Team", content: <TeamSection canManage={isAdmin} /> },
            {
              id: "safeguards",
              label: "Safeguards",
              content: <SafeguardsSection org={organization} canEdit={isAdmin} />,
            },
            { id: "bank", label: "Bank file", content: <BankFileSection canEdit={isAdmin} /> },
          ]}
        />
      )}
    </QueryView>
  );
}
