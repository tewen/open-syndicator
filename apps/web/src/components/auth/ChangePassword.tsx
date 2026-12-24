// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { authApi, errorMessage, isApiError } from "@/lib/api";
import { FormAlert } from "./FormAlert";
import { EMPTY_NEW_PASSWORD, NewPasswordFields, validateNewPassword } from "./NewPasswordFields";

export function ChangePassword() {
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [value, setValue] = useState(EMPTY_NEW_PASSWORD);
  const [errors, setErrors] = useState<{ current?: string; password?: string; again?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = validateNewPassword(value);
    if (!current) found.current = "Enter your current password.";
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    setError(null);
    try {
      await authApi.changePassword({ currentPassword: current, newPassword: value.password });
      setCurrent("");
      setValue(EMPTY_NEW_PASSWORD);
      toast.show({
        title: "Password changed",
        description: "Your other devices were signed out.",
        tone: "success",
      });
    } catch (err) {
      if (isApiError(err) && err.redirecting) return;
      if (isApiError(err) && err.code === "wrong_password")
        setErrors({ current: "That isn't your current password." });
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Password" description="Changing it signs out your other devices." className="max-w-xl">
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {error ? <FormAlert>{error}</FormAlert> : null}
        <Input
          label="Current password"
          type="password"
          autoComplete="current-password"
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          error={errors.current}
        />
        <NewPasswordFields value={value} onChange={setValue} errors={errors} />
        <div>
          <Button type="submit" loading={busy} loadingLabel="Saving">
            Change password
          </Button>
        </div>
      </form>
    </Card>
  );
}
