// SPDX-License-Identifier: AGPL-3.0-only
import type { TextareaHTMLAttributes } from "react";
import { FieldError, FieldHint, FieldLabel, controlClasses, useFieldIds, type FieldBaseProps } from "./Field";

export interface TextareaProps extends FieldBaseProps, TextareaHTMLAttributes<HTMLTextAreaElement> {
  className?: string;
}

export function Textarea({
  label,
  hint,
  error,
  hideLabel,
  optional,
  id: idProp,
  className,
  rows = 4,
  ...rest
}: TextareaProps) {
  const { id, hintId, errorId, describedBy, invalid } = useFieldIds(idProp, hint, error);
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} hidden={hideLabel} optional={optional}>
        {label}
      </FieldLabel>
      <textarea
        id={id}
        rows={rows}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={controlClasses(invalid, "py-2.5 leading-6")}
        {...rest}
      />
      {hint ? <FieldHint id={hintId}>{hint}</FieldHint> : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}
