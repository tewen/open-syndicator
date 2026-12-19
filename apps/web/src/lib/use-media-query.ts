// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSyncExternalStore } from "react";

/** Subscribe to a media query. Returns `serverDefault` during SSR and hydration. */
export function useMediaQuery(query: string, serverDefault = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverDefault,
  );
}

/** Matches the design system's tablet/desktop breakpoint (Tailwind `md`, 768px). */
export const DESKTOP_QUERY = "(min-width: 48rem)";

export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_QUERY, true);
}
