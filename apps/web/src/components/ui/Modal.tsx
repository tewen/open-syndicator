// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { cx } from "@/lib/cx";

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), ' +
  'textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("inert") && el.getClientRects().length > 0,
  );
}

export interface ModalProps {
  open: boolean;
  /** Called on Esc, backdrop click, the close button, or any programmatic dismissal. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Sticky footer, typically action buttons. */
  footer?: ReactNode;
  /** Element to focus when opened. Defaults to the first focusable control in the body. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Hide the title visually (still used as the accessible name). */
  hideTitle?: boolean;
  /** Prevent closing by backdrop click (Esc and the close button still work). */
  dismissOnBackdrop?: boolean;
  className?: string;
}

interface InternalProps extends ModalProps {
  variant: "dialog" | "sheet";
}

/**
 * Accessible modal built on the native <dialog> element (top layer, inert background). Adds an
 * explicit focus trap, Esc handling, and returns focus to the previously focused element on close.
 */
function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  initialFocusRef,
  hideTitle = false,
  dismissOnBackdrop = true,
  className,
  variant,
}: InternalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const restoreFocus = useCallback(() => {
    const el = returnFocusTo.current;
    returnFocusTo.current = null;
    if (el && el.isConnected) el.focus();
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      const target =
        initialFocusRef?.current ?? (bodyRef.current ? focusables(bodyRef.current)[0] : undefined);
      (target ?? dialog).focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocusRef]);

  // If the component unmounts while open, still give focus back.
  useEffect(() => () => restoreFocus(), [restoreFocus]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      tabIndex={-1}
      onCancel={(e) => {
        // Esc: keep React in control of the open state.
        e.preventDefault();
        onCloseRef.current();
      }}
      onClose={() => {
        restoreFocus();
        if (open) onCloseRef.current();
      }}
      onClick={(e) => {
        if (dismissOnBackdrop && e.target === e.currentTarget) onCloseRef.current();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Tab" || !ref.current) return;
        const items = focusables(ref.current);
        if (items.length === 0) {
          e.preventDefault();
          return;
        }
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
      className={cx(
        "bg-surface p-0 text-fg shadow-lg outline-none",
        variant === "sheet"
          ? "os-anim-sheet safe-bottom m-0 mt-auto max-h-[88dvh] w-full max-w-none rounded-t-2xl"
          : "os-anim-pop m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg rounded-2xl",
        className,
      )}
    >
      {open ? (
        <div
          className={cx("flex flex-col", variant === "sheet" ? "max-h-[88dvh]" : "max-h-[calc(100dvh-2rem)]")}
        >
          {variant === "sheet" ? (
            <div className="flex justify-center pt-2" aria-hidden="true">
              <span className="h-1 w-10 rounded-full bg-border-strong/60" />
            </div>
          ) : null}
          <div className="flex items-start justify-between gap-2 px-5 pt-3 pb-1">
            <div className={cx("min-w-0 pt-2", hideTitle && "sr-only")}>
              <h2 id={titleId} className="text-lg leading-snug font-semibold">
                {title}
              </h2>
              {description ? (
                <p id={descId} className="mt-1 text-sm text-fg-muted">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onCloseRef.current()}
              className="-mr-2 ml-auto inline-flex size-tap shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-2 hover:text-fg"
              aria-label="Close"
            >
              <svg viewBox="0 0 20 20" className="size-5" aria-hidden="true" fill="currentColor">
                <path d="M5.3 5.3a1 1 0 0 1 1.4 0L10 8.6l3.3-3.3a1 1 0 1 1 1.4 1.4L11.4 10l3.3 3.3a1 1 0 0 1-1.4 1.4L10 11.4l-3.3 3.3a1 1 0 0 1-1.4-1.4L8.6 10 5.3 6.7a1 1 0 0 1 0-1.4Z" />
              </svg>
            </button>
          </div>
          <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-2 pb-5">
            {children}
          </div>
          {footer ? (
            <div className="flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end">
              {footer}
            </div>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}

/** Centered modal dialog. */
export function Dialog(props: ModalProps) {
  return <Modal {...props} variant="dialog" />;
}

/** Bottom sheet for mobile action menus and secondary navigation. */
export function BottomSheet(props: ModalProps) {
  return <Modal {...props} variant="sheet" />;
}
