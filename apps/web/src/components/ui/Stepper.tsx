// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { cx } from "@/lib/cx";
import { Button } from "./Button";

/**
 * Result of a step validator: true (or undefined) when valid; otherwise an error message, or a
 * map of field errors.
 */
export type StepValidationResult = true | undefined | string | Record<string, string>;

export interface StepDefinition {
  id: string;
  title: string;
  description?: string;
  /** Rendered for the step. May be a function receiving the current field errors. */
  content: ReactNode | ((ctx: StepperContextValue) => ReactNode);
  /** Per-step validation hook, run before advancing. Can be async (e.g. server-side checks). */
  validate?: () => StepValidationResult | Promise<StepValidationResult>;
}

export interface StepperContextValue {
  index: number;
  total: number;
  isFirst: boolean;
  isLast: boolean;
  /** Field errors from the last failed validation of the current step. */
  fieldErrors: Record<string, string>;
  goBack: () => void;
  goTo: (index: number) => void;
}

const StepperContext = createContext<StepperContextValue | null>(null);

/** Access stepper state from inside a step's content. */
export function useStepper(): StepperContextValue {
  const ctx = useContext(StepperContext);
  if (!ctx) throw new Error("useStepper must be used inside <Stepper>");
  return ctx;
}

export interface StepperProps {
  steps: readonly StepDefinition[];
  /** Called after the last step validates. */
  onComplete: () => void | Promise<void>;
  completeLabel?: string;
  /** Accessible name for the whole form. */
  label: string;
  /** Fired whenever the active step changes. */
  onStepChange?: (index: number) => void;
  className?: string;
}

/**
 * Guided multi-step form: progress indicator, back/next, and per-step validation. Each step is a
 * <form> so Enter submits ("Next") and native constraint validation still applies.
 */
export function Stepper({
  steps,
  onComplete,
  completeLabel = "Finish",
  label,
  onStepChange,
  className,
}: StepperProps) {
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  const total = steps.length;
  const step = steps[index];

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // Move focus to the new step's heading so screen reader users hear the change.
    headingRef.current?.focus();
    onStepChange?.(index);
  }, [index, onStepChange]);

  const goTo = (i: number) => {
    if (i < 0 || i >= total) return;
    setStepError(null);
    setFieldErrors({});
    setIndex(i);
  };

  const ctx: StepperContextValue = {
    index,
    total,
    isFirst: index === 0,
    isLast: index === total - 1,
    fieldErrors,
    goBack: () => goTo(index - 1),
    goTo: (i) => {
      if (i <= index) goTo(i); // only allow jumping back to completed steps
    },
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!step || busy) return;
    setBusy(true);
    try {
      const result = step.validate ? await step.validate() : true;
      if (result !== true && result !== undefined) {
        if (typeof result === "string") {
          setStepError(result);
          setFieldErrors({});
        } else {
          setStepError("Please fix the highlighted fields.");
          setFieldErrors(result);
        }
        return;
      }
      setStepError(null);
      setFieldErrors({});
      if (index === total - 1) await onComplete();
      else setIndex(index + 1);
    } finally {
      setBusy(false);
    }
  };

  if (!step) return null;
  const percent = Math.round(((index + 1) / total) * 100);

  return (
    <StepperContext.Provider value={ctx}>
      <div className={cx("flex flex-col gap-5", className)}>
        {/* Progress */}
        <div>
          <p className="text-sm font-medium text-fg-muted">
            Step <span className="num">{index + 1}</span> of <span className="num">{total}</span>
          </p>
          <div
            role="progressbar"
            aria-label={`${label} progress`}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={index + 1}
            aria-valuetext={`Step ${index + 1} of ${total}: ${step.title}`}
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
          >
            <div
              className="h-full rounded-full bg-brand transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
          <ol className="mt-3 hidden gap-2 md:flex" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={s.id} className="flex-1" aria-current={i === index ? "step" : undefined}>
                <span
                  className={cx(
                    "flex items-center gap-2 border-t-2 pt-2 text-sm",
                    i < index && "border-brand text-fg",
                    i === index && "border-brand font-semibold text-fg",
                    i > index && "border-border text-fg-muted",
                  )}
                >
                  <span
                    className={cx(
                      "num inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                      i <= index ? "bg-brand text-on-brand" : "bg-surface-2 text-fg-muted",
                    )}
                    aria-hidden="true"
                  >
                    {i < index ? "✓" : i + 1}
                  </span>
                  {s.title}
                  {i < index ? <span className="sr-only">(completed)</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </div>

        <form onSubmit={onSubmit} aria-label={label} className="flex flex-col gap-5">
          <div>
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="text-xl font-semibold outline-none focus-visible:outline-3"
            >
              {step.title}
            </h2>
            {step.description ? <p className="mt-1 text-fg-muted">{step.description}</p> : null}
          </div>

          {stepError ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
            >
              {stepError}
            </div>
          ) : null}

          <div className="flex flex-col gap-4">
            {typeof step.content === "function" ? step.content(ctx) : step.content}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-between">
            <Button
              variant="secondary"
              onClick={ctx.goBack}
              disabled={ctx.isFirst || busy}
              className={ctx.isFirst ? "sm:invisible" : undefined}
            >
              Back
            </Button>
            <Button type="submit" loading={busy} loadingLabel="Checking">
              {ctx.isLast ? completeLabel : "Next"}
            </Button>
          </div>
        </form>
      </div>
    </StepperContext.Provider>
  );
}
