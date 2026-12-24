// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Input } from "@/components/ui/Input";

export const MIN_PASSWORD_LENGTH = 12;

export interface NewPassword {
  password: string;
  again: string;
}
export const EMPTY_NEW_PASSWORD: NewPassword = { password: "", again: "" };

export function validateNewPassword(v: NewPassword): Partial<NewPassword> {
  const errors: Partial<NewPassword> = {};
  if (v.password.length < MIN_PASSWORD_LENGTH)
    errors.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  else if (v.again !== v.password) errors.again = "The passwords don't match.";
  return errors;
}

export function NewPasswordFields({
  value,
  onChange,
  errors,
}: {
  value: NewPassword;
  onChange: (v: NewPassword) => void;
  errors: Partial<NewPassword>;
}) {
  return (
    <>
      <Input
        label="New password"
        hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        type="password"
        autoComplete="new-password"
        required
        value={value.password}
        onChange={(e) => onChange({ ...value, password: e.target.value })}
        error={errors.password}
      />
      <Input
        label="New password again"
        type="password"
        autoComplete="new-password"
        required
        value={value.again}
        onChange={(e) => onChange({ ...value, again: e.target.value })}
        error={errors.again}
      />
    </>
  );
}
