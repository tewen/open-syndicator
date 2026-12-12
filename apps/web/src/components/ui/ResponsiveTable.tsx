// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import type { Key, ReactNode } from "react";
import { cx } from "@/lib/cx";
import { ScrollRegion } from "./ScrollRegion";

export interface Column<T> {
  /** Stable column id. */
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** The card title on mobile. Exactly one column should be primary; defaults to the first. */
  primary?: boolean;
  /** Right-align and use tabular numerals (money, counts). */
  numeric?: boolean;
  /** Omit this column from the stacked mobile card. */
  hideOnMobile?: boolean;
  /** Extra classes for the desktop <td>/<th>. */
  className?: string;
}

export interface ResponsiveTableProps<T> {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => Key;
  /** Accessible name for the table (rendered as a visually hidden caption unless captionVisible). */
  caption: string;
  captionVisible?: boolean;
  /** Per-row trailing actions (e.g. an ActionMenu). Shown in the last column / card corner. */
  rowActions?: (row: T) => ReactNode;
  /** Optional per-row link target. The primary cell becomes a link. */
  rowHref?: (row: T) => string;
  empty?: ReactNode;
  className?: string;
}

/**
 * A data table at >=768px that becomes a list of stacked cards below 768px. Both layouts are
 * server-rendered and toggled with CSS, so there is no layout shift or client JS involved.
 */
export function ResponsiveTable<T>({
  columns,
  rows,
  rowKey,
  caption,
  captionVisible = false,
  rowActions,
  rowHref,
  empty,
  className,
}: ResponsiveTableProps<T>) {
  const primary = columns.find((c) => c.primary) ?? columns[0];
  const secondary = columns.filter((c) => c !== primary && !c.hideOnMobile);

  if (rows.length === 0 && empty) return <>{empty}</>;

  const primaryCell = (row: T) => {
    const content = primary ? primary.cell(row) : null;
    const href = rowHref?.(row);
    return href ? (
      <Link
        href={href}
        className="inline-flex min-h-tap items-center font-medium text-brand-text underline-offset-2 hover:underline"
      >
        {content}
      </Link>
    ) : (
      content
    );
  };

  return (
    <div className={className}>
      {/* Desktop / tablet: real table */}
      <ScrollRegion
        label={caption}
        className="relative hidden overflow-x-auto rounded-xl border border-border bg-surface shadow-sm md:block"
      >
        <table className="w-full border-collapse text-left text-[0.9375rem]">
          <caption className={cx(captionVisible ? "px-4 py-3 text-left font-semibold" : "sr-only")}>
            {caption}
          </caption>
          <thead>
            <tr className="border-b border-border bg-surface-2">
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  className={cx(
                    "px-4 py-3 text-xs font-semibold tracking-wide text-fg-muted uppercase",
                    c.numeric && "text-right",
                    c.className,
                  )}
                >
                  {c.header}
                </th>
              ))}
              {rowActions ? (
                <th scope="col" className="w-16 px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)} className="border-b border-border last:border-b-0 hover:bg-surface-2/60">
                {columns.map((c) =>
                  c === primary ? (
                    <th
                      key={c.id}
                      scope="row"
                      className={cx("px-4 py-3 font-medium", c.numeric && "num text-right", c.className)}
                    >
                      {primaryCell(row)}
                    </th>
                  ) : (
                    <td
                      key={c.id}
                      className={cx("px-4 py-3 align-middle", c.numeric && "num text-right", c.className)}
                    >
                      {c.cell(row)}
                    </td>
                  ),
                )}
                {rowActions ? <td className="px-2 py-1 text-right">{rowActions(row)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>

      {/* Mobile: stacked cards */}
      <section aria-label={caption} className="md:hidden">
        {captionVisible ? <h3 className="mb-2 font-semibold">{caption}</h3> : null}
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={rowKey(row)} className="rounded-xl border border-border bg-surface p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 text-base font-semibold break-words">{primaryCell(row)}</div>
                {rowActions ? <div className="-my-2 -mr-2 shrink-0">{rowActions(row)}</div> : null}
              </div>
              {secondary.length > 0 ? (
                <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-sm">
                  {secondary.map((c) => (
                    <div key={c.id} className="flex items-baseline justify-between gap-4">
                      <dt className="shrink-0 text-fg-muted">{c.header}</dt>
                      <dd className={cx("min-w-0 text-right break-words", c.numeric && "num")}>
                        {c.cell(row)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
