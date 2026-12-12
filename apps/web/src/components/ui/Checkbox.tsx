// SPDX-License-Identifier: AGPL-3.0-only
import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";
import { FieldError, FieldHint, useFieldIds } from "./Field";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
}

/** Native checkbox; the whole label row is the 44px touch target. */
export function Checkbox({ label, hint, error, id: idProp, className, ...rest }: CheckboxProps) {
  const { id, hintId, errorId, describedBy, invalid } = useFieldIds(idProp, hint, error);
  return (
    <div className={className}>
      <label htmlFor={id} className="flex min-h-tap cursor-pointer items-center gap-3 py-1">
        <input
          id={id}
          type="checkbox"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={cx(
            "size-5 shrink-0 cursor-pointer rounded border-border-strong",
            invalid && "outline-2 outline-danger",
          )}
          {...rest}
        />
        <span className="text-[0.9375rem] text-fg">{label}</span>
      </label>
      {hint ? (
        <div className="pl-8">
          <FieldHint id={hintId}>{hint}</FieldHint>
        </div>
      ) : null}
      {error ? (
        <div className="pl-8">
          <FieldError id={errorId}>{error}</FieldError>
        </div>
      ) : null}
    </div>
  );
}
