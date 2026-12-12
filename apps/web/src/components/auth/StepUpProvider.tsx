// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { authApi, errorMessage, setStepUpHandler } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";

/**
 * Registers the API client's step-up handler. When the API answers 403 "step_up_required", this
 * opens a re-authentication dialog; on success the original request is retried automatically.
 */
export function StepUpProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"password" | "code">("password");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(
    () =>
      setStepUpHandler(
        () =>
          new Promise<boolean>((resolve) => {
            resolver.current = resolve;
            setMode("password");
            setValue("");
            setError(null);
            setOpen(true);
          }),
      ),
    [],
  );

  const finish = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) {
      setError(mode === "password" ? "Enter your password." : "Enter the 6-digit code.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.stepUp(mode === "password" ? { password: value } : { code: value.replace(/\s/g, "") });
      finish(true);
    } catch (err) {
      setError(errorMessage(err, "That didn't work. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {children}
      <Dialog
        open={open}
        onClose={() => finish(false)}
        title="Confirm it's you"
        description="This action needs a recent sign-in. Confirm your identity to continue."
      >
        <form id="step-up-form" onSubmit={onSubmit} className="flex flex-col gap-4">
          {mode === "password" ? (
            <Input
              key="password"
              label="Password"
              type="password"
              autoComplete="current-password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              error={error ?? undefined}
            />
          ) : (
            <Input
              key="code"
              label="Authenticator code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              error={error ?? undefined}
            />
          )}
          <Button
            variant="ghost"
            className="self-start"
            onClick={() => {
              setMode(mode === "password" ? "code" : "password");
              setValue("");
              setError(null);
            }}
          >
            {mode === "password" ? "Use an authenticator code instead" : "Use your password instead"}
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => finish(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Confirm
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
