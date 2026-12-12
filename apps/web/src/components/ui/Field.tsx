// SPDX-License-Identifier: AGPL-3.0-only
import { useId, type ReactNode } from "react";
import { cx } from "@/lib/cx";

export interface FieldBaseProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Visually hide the label (it stays available to assistive tech). */
  hideLabel?: boolean;
  /** Mark optional fields in the label instead of required ones. */
  optional?: boolean;
}

export const controlBase =
  "block w-full min-h-tap rounded-lg border bg-surface px-3 text-base text-fg " +
  "placeholder:text-fg-subtle transition-colors duration-150 " +
  "disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-muted " +
  "focus-visible:outline-3 focus-visible:outline-offset-1";

export function controlClasses(invalid: boolean, className?: string) {
  return cx(controlBase, invalid ? "border-danger" : "border-border-strong", className);
}

export interface FieldIds {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
}

/** Generates ids for the control, hint and error so they can be wired with aria-describedby. */
export function useFieldIds(
  idProp: string | undefined,
  hint: ReactNode,
  error: ReactNode,
): FieldIds & { hintId: string; errorId: string } {
  const auto = useId();
  const id = idProp ?? `f${auto}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return { id, hintId, errorId, describedBy, invalid: Boolean(error) };
}

export function FieldLabel({
  htmlFor,
  children,
  hidden,
  optional,
  id,
}: {
  htmlFor: string;
  children: ReactNode;
  hidden?: boolean;
  optional?: boolean;
  id?: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      id={id}
      className={cx("mb-1.5 block text-sm font-medium text-fg", hidden && "sr-only")}
    >
      {children}
      {optional ? <span className="ml-1 font-normal text-fg-muted">(optional)</span> : null}
    </label>
  );
}

export function FieldHint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 text-sm text-fg-muted">
      {children}
    </p>
  );
}

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-danger">
      <svg viewBox="0 0 20 20" className="mt-0.5 size-4 shrink-0" aria-hidden="true" fill="currentColor">
        <path d="M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm-.75 4h1.5v5.5h-1.5V6Zm.75 9a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
      </svg>
      <span>{children}</span>
    </p>
  );
}
