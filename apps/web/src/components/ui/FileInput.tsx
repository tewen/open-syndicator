// SPDX-License-Identifier: AGPL-3.0-only
import type { InputHTMLAttributes, Ref } from "react";
import { FieldError, FieldHint, FieldLabel, useFieldIds, type FieldBaseProps } from "./Field";

export interface FileInputProps
  extends FieldBaseProps, Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "prefix"> {
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

/** Native file picker with label, hint and error wiring. */
export function FileInput({
  label,
  hint,
  error,
  hideLabel,
  optional,
  id: idProp,
  className,
  ...rest
}: FileInputProps) {
  const { id, hintId, errorId, describedBy, invalid } = useFieldIds(idProp, hint, error);
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} hidden={hideLabel} optional={optional}>
        {label}
      </FieldLabel>
      <input
        id={id}
        type="file"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={`block min-h-tap w-full rounded-lg border bg-surface text-[0.9375rem] text-fg file:mr-3 file:min-h-tap file:cursor-pointer file:border-0 file:border-r file:border-border file:bg-surface-2 file:px-4 file:font-medium file:text-fg ${invalid ? "border-danger" : "border-border-strong"}`}
        {...rest}
      />
      {hint ? <FieldHint id={hintId}>{hint}</FieldHint> : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}
