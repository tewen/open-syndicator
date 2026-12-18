// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState, type InputHTMLAttributes } from "react";
import { centsToDollarString, parseDollarsToCents } from "@/lib/money";
import { Input } from "./Input";
import type { FieldBaseProps } from "./Field";

export interface MoneyInputProps
  extends
    FieldBaseProps,
    Omit<
      InputHTMLAttributes<HTMLInputElement>,
      "value" | "defaultValue" | "onChange" | "type" | "prefix" | "size"
    > {
  /** Current value as integer cents (string). "" means blank. */
  valueCents?: string;
  defaultValueCents?: string;
  /**
   * Called on every edit with integer cents as a string ("" when blank), or null while the typed
   * text is not a valid amount.
   */
  onChangeCents?: (cents: string | null) => void;
  /** When set, a hidden input with this name carries the cents value for native form posts. */
  name?: string;
  className?: string;
}

function display(cents: string | undefined): string {
  return cents ? centsToDollarString(cents) : "";
}

/**
 * Dollar amount input. Users type dollars ("1,250.50"); the component emits integer cents as a
 * string ("125050"). No floating-point math is involved at any point.
 */
export function MoneyInput({
  valueCents,
  defaultValueCents,
  onChangeCents,
  name,
  error,
  onBlur,
  ...rest
}: MoneyInputProps) {
  const [text, setText] = useState(() => display(valueCents ?? defaultValueCents));
  const [touched, setTouched] = useState(false);
  const [lastExternal, setLastExternal] = useState(valueCents);

  // Sync when the controlled value changes from outside (not as an echo of our own edit).
  if (valueCents !== lastExternal) {
    setLastExternal(valueCents);
    if (parseDollarsToCents(text) !== (valueCents ?? "")) setText(display(valueCents));
  }

  const parsed = parseDollarsToCents(text);
  const ownError = touched && parsed === null ? "Enter a dollar amount, for example 1,250.00" : undefined;

  return (
    <>
      <Input
        {...rest}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        prefix="$"
        value={text}
        error={error ?? ownError}
        className={rest.className}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          onChangeCents?.(parseDollarsToCents(next));
        }}
        onBlur={(e) => {
          setTouched(true);
          const cents = parseDollarsToCents(text);
          if (cents) setText(centsToDollarString(cents));
          onBlur?.(e);
        }}
      />
      {name ? <input type="hidden" name={name} value={parsed ?? ""} /> : null}
    </>
  );
}
