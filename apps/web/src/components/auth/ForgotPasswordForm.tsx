// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { authApi, errorMessage, isApiError } from "@/lib/api";
import { FormAlert } from "./FormAlert";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    const bad = !/^[^\s@]+@[^\s@]+$/.test(address);
    setFieldError(bad ? "Enter a valid email address." : undefined);
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      await authApi.forgotPassword(address);
      setSent(true);
    } catch (err) {
      setError(
        isApiError(err) && err.status === 429
          ? "Too many attempts. Wait a minute and try again."
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };

  if (sent)
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="success">
          If {email.trim()} has an account, a link to reset the password is on its way.
        </FormAlert>
        <p className="text-sm text-fg-muted">
          The link expires in 1 hour. If nothing arrives in a few minutes, check your spam folder.
        </p>
        <ButtonLink href="/login" variant="secondary">
          Back to sign in
        </ButtonLink>
      </div>
    );

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Input
        label="Email"
        type="email"
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={fieldError}
      />
      <Button type="submit" size="lg" block loading={busy} loadingLabel="Sending">
        Email me a link
      </Button>
      <ButtonLink href="/login" variant="ghost">
        Back to sign in
      </ButtonLink>
    </form>
  );
}
