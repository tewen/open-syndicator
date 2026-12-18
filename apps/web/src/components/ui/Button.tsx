// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "lg";

const base =
  "relative inline-flex min-h-tap min-w-tap items-center justify-center gap-2 rounded-lg font-medium " +
  "select-none transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-55 " +
  "aria-disabled:cursor-not-allowed aria-disabled:opacity-55";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-brand text-on-brand hover:bg-brand-strong shadow-sm",
  secondary: "border border-border-strong bg-surface text-fg hover:bg-surface-2",
  ghost: "text-fg hover:bg-surface-2",
  danger: "bg-danger text-surface hover:opacity-90 shadow-sm",
};

const sizes: Record<ButtonSize, string> = {
  md: "px-4 text-[0.9375rem]",
  lg: "px-5 text-base min-h-12",
};

export function buttonClasses(
  opts: { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; className?: string } = {},
) {
  return cx(
    base,
    variants[opts.variant ?? "primary"],
    sizes[opts.size ?? "md"],
    opts.block && "w-full",
    opts.className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** Shows a spinner, sets aria-busy and blocks clicks while keeping the label readable. */
  loading?: boolean;
  /** Text announced while loading (defaults to "Working"). */
  loadingLabel?: string;
  icon?: ReactNode;
}

export function Button({
  variant,
  size,
  block,
  loading = false,
  loadingLabel = "Working",
  icon,
  className,
  children,
  disabled,
  type = "button",
  onClick,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses({ variant, size, block, className })}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? (
        <Spinner className="shrink-0" />
      ) : icon ? (
        <span className="shrink-0" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span>{children}</span>
      {loading ? <span className="sr-only">{loadingLabel}</span> : null}
    </button>
  );
}

export interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
}

export function ButtonLink({ href, variant, size, block, className, ...rest }: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={cx(buttonClasses({ variant, size, block, className }), "no-underline")}
      {...rest}
    />
  );
}
