// SPDX-License-Identifier: AGPL-3.0-only
import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { FieldError, FieldHint, FieldLabel, controlClasses, useFieldIds, type FieldBaseProps } from "./Field";

export interface InputProps
  extends FieldBaseProps, Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  /** Content rendered inside the control on the left, e.g. a currency symbol. */
  prefix?: ReactNode;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

export function Input({
  label,
  hint,
  error,
  hideLabel,
  optional,
  prefix,
  id: idProp,
  className,
  ...rest
}: InputProps) {
  const { id, hintId, errorId, describedBy, invalid } = useFieldIds(idProp, hint, error);
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} hidden={hideLabel} optional={optional}>
        {label}
      </FieldLabel>
      <div className="relative">
        {prefix ? (
          <span
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-fg-muted"
            aria-hidden="true"
          >
            {prefix}
          </span>
        ) : null}
        <input
          id={id}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={controlClasses(invalid, prefix ? "pl-7" : undefined)}
          {...rest}
        />
      </div>
      {hint ? <FieldHint id={hintId}>{hint}</FieldHint> : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}
