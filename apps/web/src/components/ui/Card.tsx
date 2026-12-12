// SPDX-License-Identifier: AGPL-3.0-only
import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  description?: ReactNode;
  /** Actions shown in the header (buttons, an ActionMenu). */
  actions?: ReactNode;
  footer?: ReactNode;
  /** Heading level for the title (defaults to h2). */
  headingLevel?: 2 | 3 | 4;
  /** Remove body padding (e.g. when the body is a flush list). */
  flush?: boolean;
}

export function Card({
  title,
  description,
  actions,
  footer,
  headingLevel = 2,
  flush,
  className,
  children,
  ...rest
}: CardProps) {
  const H = `h${headingLevel}` as const;
  return (
    <section className={cx("rounded-xl border border-border bg-surface shadow-sm", className)} {...rest}>
      {title || actions ? (
        <header className="flex items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
          <div className="min-w-0">
            {title ? <H className="text-base font-semibold text-fg">{title}</H> : null}
            {description ? <p className="mt-0.5 text-sm text-fg-muted">{description}</p> : null}
          </div>
          {actions ? <div className="-my-1 flex shrink-0 items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cx(!flush && "p-4 sm:p-5", flush && (title || actions) ? "mt-3" : undefined)}>
        {children}
      </div>
      {footer ? <footer className="border-t border-border px-4 py-3 sm:px-5">{footer}</footer> : null}
    </section>
  );
}
