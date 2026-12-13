// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cx } from "@/lib/cx";

export type ToastTone = "neutral" | "success" | "danger";

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Milliseconds before auto-dismiss. Error toasts stay until dismissed. */
  duration?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, "title" | "tone">> {
  id: number;
  description?: string;
  duration: number | null;
}

interface ToastApi {
  show: (opts: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

const toneStyles: Record<ToastTone, string> = {
  neutral: "border-border",
  success: "border-success/50",
  danger: "border-danger/60",
};

const toneIcon: Record<ToastTone, ReactNode> = {
  neutral: null,
  success: (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0 text-success" aria-hidden="true" fill="currentColor">
      <path d="M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm3.7 6.2-4.5 4.5a1 1 0 0 1-1.4 0l-2-2a1 1 0 1 1 1.4-1.4l1.3 1.3 3.8-3.8a1 1 0 1 1 1.4 1.4Z" />
    </svg>
  ),
  danger: (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0 text-danger" aria-hidden="true" fill="currentColor">
      <path d="M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm-.75 4h1.5v5.5h-1.5V6Zm.75 9a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
    </svg>
  ),
};

function ToastView({ toast, onDismiss }: { toast: ToastItem; onDismiss: () => void }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(toast.duration);

  useEffect(() => {
    if (remaining.current === null || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(onDismiss, remaining.current);
    return () => {
      window.clearTimeout(timer);
      if (remaining.current !== null) remaining.current -= Date.now() - started;
    };
  }, [paused, onDismiss]);

  return (
    <li
      className={cx(
        "os-anim-pop pointer-events-auto flex w-full items-start gap-3 rounded-xl border bg-surface p-3 pl-4 shadow-lg",
        toneStyles[toast.tone],
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="pt-2.5">{toneIcon[toast.tone]}</span>
      <div className="min-w-0 flex-1 py-2">
        <p className="text-[0.9375rem] font-semibold text-fg">{toast.title}</p>
        {toast.description ? <p className="mt-0.5 text-sm text-fg-muted">{toast.description}</p> : null}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={`Dismiss: ${toast.title}`}
        className="inline-flex size-tap shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-2 hover:text-fg"
      >
        <svg viewBox="0 0 20 20" className="size-4" aria-hidden="true" fill="currentColor">
          <path d="M5.3 5.3a1 1 0 0 1 1.4 0L10 8.6l3.3-3.3a1 1 0 1 1 1.4 1.4L11.4 10l3.3 3.3a1 1 0 0 1-1.4 1.4L10 11.4l-3.3 3.3a1 1 0 0 1-1.4-1.4L8.6 10 5.3 6.7a1 1 0 0 1 0-1.4Z" />
        </svg>
      </button>
    </li>
  );
}

/**
 * Toast notifications. Two always-present live regions (polite for status, assertive for errors)
 * so announcements are reliable across screen readers.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const show = useCallback((opts: ToastOptions) => {
    const id = nextId.current++;
    const tone = opts.tone ?? "neutral";
    const duration = tone === "danger" ? null : (opts.duration ?? 6000);
    setToasts((t) => [
      ...t.slice(-3),
      { id, title: opts.title, description: opts.description, tone, duration },
    ]);
    return id;
  }, []);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  const polite = toasts.filter((t) => t.tone !== "danger");
  const assertive = toasts.filter((t) => t.tone === "danger");

  const region = "pointer-events-none flex w-full flex-col gap-2";
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--os-tabbar-height)+env(safe-area-inset-bottom)+0.5rem)] z-50 flex justify-center px-3 md:inset-x-auto md:right-4 md:bottom-4 md:w-96 md:px-0">
        <div className="flex w-full max-w-md flex-col gap-2">
          {/* The live-region role sits on a wrapper: on the <ol> itself it would replace list semantics. */}
          <div role="status" aria-live="polite" aria-label="Notifications">
            <ol className={region}>
              {polite.map((t) => (
                <ToastView key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
              ))}
            </ol>
          </div>
          <div role="alert" aria-live="assertive" aria-label="Errors">
            <ol className={region}>
              {assertive.map((t) => (
                <ToastView key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
              ))}
            </ol>
          </div>
        </div>
      </div>
    </ToastContext.Provider>
  );
}
