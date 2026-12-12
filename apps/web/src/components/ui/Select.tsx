// SPDX-License-Identifier: AGPL-3.0-only
import type { SelectHTMLAttributes } from "react";
import { FieldError, FieldHint, FieldLabel, controlClasses, useFieldIds, type FieldBaseProps } from "./Field";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends FieldBaseProps, SelectHTMLAttributes<HTMLSelectElement> {
  options: readonly SelectOption[];
  /** Adds a first, empty option with this text. */
  placeholder?: string;
  className?: string;
}

export function Select({
  label,
  hint,
  error,
  hideLabel,
  optional,
  options,
  placeholder,
  id: idProp,
  className,
  ...rest
}: SelectProps) {
  const { id, hintId, errorId, describedBy, invalid } = useFieldIds(idProp, hint, error);
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} hidden={hideLabel} optional={optional}>
        {label}
      </FieldLabel>
      <div className="relative">
        <select
          id={id}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={controlClasses(invalid, "appearance-none pr-10")}
          {...rest}
        >
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
        <svg
          viewBox="0 0 20 20"
          className="pointer-events-none absolute top-1/2 right-3 size-5 -translate-y-1/2 text-fg-muted"
          aria-hidden="true"
          fill="currentColor"
        >
          <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4Z" />
        </svg>
      </div>
      {hint ? <FieldHint id={hintId}>{hint}</FieldHint> : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}
