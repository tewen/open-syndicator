// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, isApiError } from "@/lib/api";
import { Button, type ButtonVariant } from "./Button";
import { Dialog } from "./Modal";

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  variant?: ButtonVariant;
  /** Runs the action. Throwing shows the error in the dialog; resolving closes it. */
  onConfirm: () => Promise<void>;
  /** Client-side validation run first; return false to keep the dialog open (show field errors yourself). */
  validate?: () => boolean;
}

/** Confirmation with async action, in-dialog error and busy state. */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  children,
  confirmLabel,
  variant = "primary",
  onConfirm,
  validate,
}: ConfirmDialogProps) {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || (validate && !validate())) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      setBusy(false);
      onClose();
    } catch (err) {
      setBusy(false);
      if (!(isApiError(err) && err.redirecting)) setError(errorMessage(err));
    }
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant={variant} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {children}
      </form>
      {error ? (
        <p role="alert" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
