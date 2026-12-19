// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "@/lib/cx";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
  /** Optional count shown after the label. */
  count?: number;
}

export interface TabsProps {
  tabs: readonly TabItem[];
  /** Accessible name for the tab list. */
  label: string;
  defaultTabId?: string;
  /** Controlled selection. */
  selectedId?: string;
  onChange?: (id: string) => void;
  className?: string;
}

/** ARIA tabs with roving tabindex and automatic activation. Scrolls horizontally on narrow screens. */
export function Tabs({ tabs, label, defaultTabId, selectedId, onChange, className }: TabsProps) {
  const [internal, setInternal] = useState(defaultTabId ?? tabs[0]?.id);
  const current = selectedId ?? internal;
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  const select = (id: string) => {
    setInternal(id);
    onChange?.(id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.id === current);
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const tab = tabs[next];
    if (!tab) return;
    select(tab.id);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-tab-id="${CSS.escape(tab.id)}"]`)?.focus();
  };

  return (
    <div className={className}>
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div
          ref={listRef}
          role="tablist"
          aria-label={label}
          onKeyDown={onKeyDown}
          className="flex min-w-max gap-1 border-b border-border"
        >
          {tabs.map((t) => {
            const selected = t.id === current;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`${baseId}-tab-${t.id}`}
                data-tab-id={t.id}
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${t.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(t.id)}
                className={cx(
                  "-mb-px inline-flex min-h-tap items-center gap-2 border-b-2 px-3 text-[0.9375rem] font-medium whitespace-nowrap",
                  selected ? "border-brand text-fg" : "border-transparent text-fg-muted hover:text-fg",
                )}
              >
                {t.label}
                {t.count !== undefined ? (
                  <span className="num rounded-full bg-surface-2 px-2 py-0.5 text-xs text-fg-muted">
                    {t.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`${baseId}-panel-${t.id}`}
          aria-labelledby={`${baseId}-tab-${t.id}`}
          hidden={t.id !== current}
          tabIndex={0}
          className="pt-4 focus-visible:outline-offset-4"
        >
          {t.id === current ? t.content : null}
        </div>
      ))}
    </div>
  );
}
