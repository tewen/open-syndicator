// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { useIsDesktop } from "@/lib/use-media-query";
import { BottomSheet } from "./Modal";

export interface ActionMenuItem {
  id: string;
  label: string;
  /** Called after the menu closes. */
  onSelect?: () => void;
  /** Navigate instead of calling onSelect. */
  href?: string;
  tone?: "default" | "danger";
  disabled?: boolean;
  /** Shows a checkmark (e.g. the current organization). */
  checked?: boolean;
  description?: string;
}

export interface ActionMenuProps {
  /** Accessible name for the trigger and title of the mobile sheet. */
  label: string;
  items: readonly ActionMenuItem[];
  /** Visible trigger content. Defaults to a "more" (three dots) icon with `label` as its name. */
  trigger?: ReactNode;
  triggerClassName?: string;
  align?: "start" | "end";
  /** Show the label as visible text next to the default icon. */
  showLabel?: boolean;
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-5" aria-hidden="true" fill="currentColor">
      <circle cx="4" cy="10" r="1.75" />
      <circle cx="10" cy="10" r="1.75" />
      <circle cx="16" cy="10" r="1.75" />
    </svg>
  );
}

function Check({ visible }: { visible: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={cx("size-5 shrink-0", !visible && "invisible")}
      aria-hidden="true"
      fill="currentColor"
    >
      <path d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4l3.3 3.3 7.3-7.3a1 1 0 0 1 1.4 0Z" />
    </svg>
  );
}

/**
 * Dropdown menu on >=768px; a bottom sheet on smaller screens. Implements the ARIA menu button
 * pattern on desktop (arrow keys, Home/End, Esc returns focus to the trigger).
 */
export function ActionMenu({
  label,
  items,
  trigger,
  triggerClassName,
  align = "end",
  showLabel = false,
}: ActionMenuProps) {
  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const hasChecks = items.some((i) => i.checked !== undefined);

  const close = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  };

  const menuItems = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [],
    );

  // Desktop: focus first item on open; close on outside pointer down.
  useEffect(() => {
    if (!open || !isDesktop) return;
    menuItems()[0]?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, isDesktop]);

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = menuItems();
    const idx = list.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        return move(idx + 1);
      case "ArrowUp":
        return move(idx - 1);
      case "Home":
        return move(0);
      case "End":
        return move(list.length - 1);
      case "Escape":
        e.preventDefault();
        return close(true);
      case "Tab":
        return setOpen(false);
    }
  };

  const select = (item: ActionMenuItem) => {
    if (item.disabled) return;
    close(!item.href);
    item.onSelect?.();
  };

  const triggerButton = (
    <button
      ref={triggerRef}
      type="button"
      aria-haspopup={isDesktop ? "menu" : "dialog"}
      aria-expanded={open}
      aria-controls={open && isDesktop ? menuId : undefined}
      aria-label={trigger || showLabel ? undefined : label}
      onClick={() => setOpen((o) => !o)}
      onKeyDown={(e) => {
        if (isDesktop && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setOpen(true);
        }
      }}
      className={cx(
        "inline-flex min-h-tap min-w-tap items-center justify-center gap-2 rounded-lg px-2 text-fg-muted hover:bg-surface-2 hover:text-fg",
        triggerClassName,
      )}
    >
      {trigger ?? (
        <>
          <MoreIcon />
          {showLabel ? <span className="text-sm font-medium">{label}</span> : null}
        </>
      )}
    </button>
  );

  const itemClass = (item: ActionMenuItem) =>
    cx(
      "flex min-h-tap w-full items-center gap-3 rounded-lg px-3 text-left text-[0.9375rem] no-underline",
      item.tone === "danger" ? "text-danger" : "text-fg",
      item.disabled ? "cursor-not-allowed opacity-55" : "hover:bg-surface-2 focus-visible:bg-surface-2",
    );

  const itemContent = (item: ActionMenuItem) => (
    <>
      {hasChecks ? <Check visible={!!item.checked} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block">{item.label}</span>
        {item.description ? <span className="block text-sm text-fg-muted">{item.description}</span> : null}
      </span>
    </>
  );

  if (!isDesktop) {
    return (
      <>
        {triggerButton}
        <BottomSheet open={open} onClose={() => setOpen(false)} title={label}>
          <ul className="-mx-2 flex flex-col">
            {items.map((item) => (
              <li key={item.id}>
                {item.href && !item.disabled ? (
                  <Link
                    href={item.href}
                    className={itemClass(item)}
                    onClick={() => select(item)}
                    aria-current={item.checked ? "true" : undefined}
                  >
                    {itemContent(item)}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={itemClass(item)}
                    disabled={item.disabled}
                    aria-pressed={item.checked === undefined ? undefined : item.checked}
                    onClick={() => select(item)}
                  >
                    {itemContent(item)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </BottomSheet>
      </>
    );
  }

  return (
    <div ref={wrapperRef} className="relative inline-block">
      {triggerButton}
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cx(
            "os-anim-pop absolute z-40 mt-1 max-h-[60vh] min-w-56 overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-lg",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          {items.map((item) => {
            const role = item.checked === undefined ? "menuitem" : "menuitemradio";
            return item.href && !item.disabled ? (
              <Link
                key={item.id}
                href={item.href}
                role={role}
                aria-checked={item.checked}
                tabIndex={-1}
                className={itemClass(item)}
                onClick={() => select(item)}
              >
                {itemContent(item)}
              </Link>
            ) : (
              <button
                key={item.id}
                type="button"
                role={role}
                aria-checked={item.checked}
                aria-disabled={item.disabled || undefined}
                tabIndex={-1}
                className={itemClass(item)}
                onClick={() => select(item)}
              >
                {itemContent(item)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
