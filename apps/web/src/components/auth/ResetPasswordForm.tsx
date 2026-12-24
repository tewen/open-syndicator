// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { authApi, errorMessage, isApiError } from "@/lib/api";
import { FormAlert } from "./FormAlert";
import { EMPTY_NEW_PASSWORD, NewPasswordFields, validateNewPassword } from "./NewPasswordFields";

export function ResetPasswordForm() {
  // undefined until the fragment has been read in the browser; null when the link has no token.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [value, setValue] = useState(EMPTY_NEW_PASSWORD);
  const [errors, setErrors] = useState<Partial<typeof value>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"form" | "done" | "expired">("form");

  useEffect(() => setToken(new URLSearchParams(window.location.hash.slice(1)).get("token")), []);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const found = validateNewPassword(value);
    setErrors(found);
    if (Object.keys(found).length || !token) return;
    setBusy(true);
    setError(null);
    try {
      await authApi.resetPassword({ token, password: value.password });
      // The link is spent; don't leave it in the address bar or history.
      window.history.replaceState(null, "", window.location.pathname);
      setState("done");
    } catch (err) {
      if (isApiError(err) && err.code === "reset_invalid") setState("expired");
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (state === "done")
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="success">Your password is set. Sign in with it to continue.</FormAlert>
        <ButtonLink href="/login">Sign in</ButtonLink>
      </div>
    );
  if (state === "expired" || token === null)
    return (
      <div className="flex flex-col gap-4">
        <FormAlert>This link has expired or was already used.</FormAlert>
        <ButtonLink href="/forgot-password">Get a new link</ButtonLink>
      </div>
    );
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {error ? <FormAlert>{error}</FormAlert> : null}
      <NewPasswordFields value={value} onChange={setValue} errors={errors} />
      <Button type="submit" size="lg" block loading={busy} loadingLabel="Saving" disabled={!token}>
        Set password
      </Button>
    </form>
  );
}
