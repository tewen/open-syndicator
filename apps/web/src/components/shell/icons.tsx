// SPDX-License-Identifier: AGPL-3.0-only
import { cx } from "@/lib/cx";

/** Simple 24px outline icons drawn for Open Syndicator. Decorative: always aria-hidden. */
const paths = {
  dashboard: "M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z",
  investors:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.5c1.8.9 3 2.9 3 5.5",
  offerings: "M4 20V9l8-5 8 5v11M9 20v-6h6v6M4 20h16",
  funds: "M3 7h18v12H3zM3 11h18M7 15h3",
  capitalCalls: "M12 3v12m0 0-4-4m4 4 4-4M5 21h14",
  distributions: "M12 21V9m0 0-4 4m4-4 4 4M5 3h14",
  documents: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  updates: "M4 5h16v11H8l-4 4V5Zm4 5h8M8 13h5",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1c.6.5 1.3.9 2 1.2l.4 2.6h5l.4-2.6c.7-.3 1.4-.7 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z",
  reports: "M4 20V4h16v16H4Zm4-4v-5m4 5V8m4 8v-3",
  home: "M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10",
  investments: "M4 19V5M4 19h16M8 15l4-4 3 3 5-6",
  tax: "M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6M9 12h6",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9c0-4 3.6-7 8-7s8 3 8 7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  signOut: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
  chevronDown: "m6 9 6 6 6-6",
  plus: "M12 5v14M5 12h14",
  search: "m20 20-4.3-4.3M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z",
  key: "M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM12 12v9m0-4h3m-3 2h2",
  phone: "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm3 15h2",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cx("size-5 shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
