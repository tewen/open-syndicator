// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { authApi, errorMessage, isApiError } from "@/lib/api";
import { goToDestination, withNext } from "@/lib/auth-flow";
import { FormAlert } from "./FormAlert";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: typeof fieldErrors = {};
    if (!email.trim()) errs.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) errs.email = "Enter a valid email address.";
    if (!password) errs.password = "Enter your password.";
    setFieldErrors(errs);
    if (errs.email || errs.password) return;

    setBusy(true);
    setError(null);
    try {
      const res = await authApi.login({ email: email.trim(), password });
      if (res.mfaEnrollmentRequired) window.location.assign(withNext("/setup-mfa"));
      else if (res.mfaRequired) window.location.assign(withNext("/login/mfa"));
      else await goToDestination();
    } catch (err) {
      setBusy(false);
      setError(
        isApiError(err) && err.status === 401
          ? "That email and password combination is not correct."
          : isApiError(err) && err.status === 429
            ? "Too many attempts. Wait a few minutes and try again."
            : errorMessage(err),
      );
    }
  };

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Input
        label="Email"
        type="email"
        name="email"
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={fieldErrors.email}
      />
      <Input
        label="Password"
        type="password"
        name="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={fieldErrors.password}
      />
      <Button type="submit" size="lg" block loading={busy} loadingLabel="Signing in">
        Sign in
      </Button>
      <ButtonLink href="/forgot-password" variant="ghost">
        Forgot password?
      </ButtonLink>
    </form>
  );
}
