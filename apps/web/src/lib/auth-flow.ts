// SPDX-License-Identifier: AGPL-3.0-only
import { sessionApi, safeNextPath } from "./api";
import { homePathFor } from "./session";

export function nextParam(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("next");
}

/** Send a fully authenticated user to ?next= (if safe) or their default home. */
export async function goToDestination(): Promise<void> {
  const next = nextParam();
  let fallback = "/app";
  try {
    fallback = homePathFor(await sessionApi.me());
  } catch {
    // If /me fails, the destination page will handle it.
  }
  window.location.assign(safeNextPath(next, fallback));
}

export function withNext(path: string): string {
  const next = nextParam();
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}
