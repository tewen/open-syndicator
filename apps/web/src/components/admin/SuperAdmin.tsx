// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/FormAlert";
import { ErrorPanel, LoadingBlocks } from "@/components/data/QueryView";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { ResponsiveTable, type Column } from "@/components/ui/ResponsiveTable";
import { errorMessage, isApiError, superAdminApi, type OrganizationAccount } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

const columns: Column<OrganizationAccount>[] = [
  { id: "name", header: "Organization", primary: true, cell: (o) => o.name },
  { id: "slug", header: "Short name", cell: (o) => o.slug },
  {
    id: "admins",
    header: "Admins",
    cell: (o) => <span className="break-all">{o.adminEmails.join(", ") || "None"}</span>,
  },
  { id: "created", header: "Created", cell: (o) => formatDateTime(o.createdAt) },
];

function SignIn({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username || !password) {
      setError("Enter the username and password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await superAdminApi.login({ username, password });
      onDone();
    } catch (err) {
      setBusy(false);
      setError(
        isApiError(err) && err.status === 429
          ? "Too many attempts. Wait a minute and try again."
          : errorMessage(err),
      );
    }
  };
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-semibold tracking-tight">Server admin</h1>
      <p className="mb-6 text-fg-muted">
        For whoever runs this server. Sponsors and investors sign in on the main page.
      </p>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error ? <FormAlert>{error}</FormAlert> : null}
        <Input
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <Input
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" size="lg" block loading={busy} loadingLabel="Signing in">
          Sign in
        </Button>
      </form>
    </Card>
  );
}

const EMPTY = { organizationName: "", organizationSlug: "", adminName: "", adminEmail: "" };

function CreateOrganization({
  onCreated,
  onError,
}: {
  onCreated: () => void;
  onError: (e: unknown) => boolean;
}) {
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Partial<typeof EMPTY>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (key: keyof typeof EMPTY) => ({
    value: form[key],
    error: errors[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
    required: true,
    autoComplete: "off",
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      organizationName: form.organizationName.trim(),
      organizationSlug: form.organizationSlug.trim(),
      adminName: form.adminName.trim(),
      adminEmail: form.adminEmail.trim(),
    };
    const found: typeof errors = {};
    if (!body.organizationName) found.organizationName = "Enter the organization's name.";
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(body.organizationSlug))
      found.organizationSlug = "Use 2 to 63 lowercase letters, numbers and hyphens.";
    if (!body.adminName) found.adminName = "Enter the admin's name.";
    if (!/^[^\s@]+@[^\s@]+$/.test(body.adminEmail)) found.adminEmail = "Enter a valid email address.";
    setErrors(found);
    setDone(null);
    setError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const { existingUser } = await superAdminApi.createOrganization(body);
      setForm(EMPTY);
      setDone(
        existingUser
          ? `${body.organizationName} is ready. ${body.adminEmail} already has an account and was emailed a sign-in link.`
          : `${body.organizationName} is ready. ${body.adminEmail} was emailed a link to choose a password.`,
      );
      onCreated();
    } catch (err) {
      if (isApiError(err) && err.code === "slug_taken")
        setErrors({ organizationSlug: "That short name is already taken." });
      else if (!onError(err)) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="New organization" description="Creates the sponsor's account and emails its first admin.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error ? <FormAlert>{error}</FormAlert> : null}
        {done ? <FormAlert tone="success">{done}</FormAlert> : null}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Input label="Organization name" maxLength={200} {...field("organizationName")} />
          <Input
            label="Short name"
            hint="Used in web addresses, for example harbor-capital."
            maxLength={63}
            autoCapitalize="none"
            spellCheck={false}
            {...field("organizationSlug")}
          />
          <Input label="Admin's name" maxLength={200} {...field("adminName")} />
          <Input
            label="Admin's email"
            type="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            {...field("adminEmail")}
          />
        </div>
        <div>
          <Button type="submit" loading={busy} loadingLabel="Creating">
            Create organization
          </Button>
        </div>
      </form>
    </Card>
  );
}

type State =
  | { status: "loading" | "signedOut" | "off" }
  | { status: "ready"; items: OrganizationAccount[] }
  | { status: "error"; message: string };

export function SuperAdmin() {
  const [state, setState] = useState<State>({ status: "loading" });
  /** Handles the errors that change the whole screen; false if the caller should show it. */
  const screenError = useCallback((err: unknown): boolean => {
    if (!isApiError(err)) return false;
    if (err.status === 401) setState({ status: "signedOut" });
    else if (err.status === 404) setState({ status: "off" });
    else return false;
    return true;
  }, []);
  const load = useCallback(async () => {
    try {
      const { items } = await superAdminApi.organizations();
      setState({ status: "ready", items });
    } catch (err) {
      if (!screenError(err)) setState({ status: "error", message: errorMessage(err) });
    }
  }, [screenError]);
  useEffect(() => void load(), [load]);

  if (state.status === "signedOut") return <SignIn onDone={() => void load()} />;
  if (state.status === "off")
    return (
      <Card className="mx-auto max-w-md">
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">Server admin is off</h1>
        <p className="text-fg-muted">
          Set SUPER_ADMIN_USERNAME and SUPER_ADMIN_PASSWORD on the API and restart it.
        </p>
      </Card>
    );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Organizations</h1>
        {state.status === "ready" ? (
          <Button
            variant="secondary"
            onClick={async () => {
              await superAdminApi.logout().catch(() => undefined);
              void load();
            }}
          >
            Sign out
          </Button>
        ) : null}
      </div>
      {state.status === "loading" ? <LoadingBlocks label="Loading organizations" rows={3} /> : null}
      {state.status === "error" ? (
        <ErrorPanel what="Organizations" message={state.message} onRetry={() => void load()} />
      ) : null}
      {state.status === "ready" ? (
        <>
          <CreateOrganization onCreated={() => void load()} onError={screenError} />
          <ResponsiveTable
            caption="Organizations"
            columns={columns}
            rows={state.items}
            rowKey={(o) => o.id}
            empty={<EmptyState title="No organizations yet" description="Create the first one above." />}
          />
        </>
      ) : null}
    </div>
  );
}
