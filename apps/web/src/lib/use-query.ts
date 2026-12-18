// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "./api";

export type QueryState<T> =
  | { status: "loading"; data: T | undefined; error: null }
  | { status: "error"; data: T | undefined; error: string }
  | { status: "ready"; data: T; error: null };

export type Query<T> = QueryState<T> & {
  /** Refetch; keeps showing the previous data while loading. */
  reload: () => void;
  /** Replace the data locally (e.g. with a mutation response). */
  setData: (data: T) => void;
};

/**
 * Minimal data loader for client pages: aborts on unmount or dependency change, ignores auth
 * redirects, and exposes reload/setData for mutations. `fetcher` may return null to skip.
 */
export function useQuery<T>(
  fetcher: ((signal: AbortSignal) => Promise<T>) | null,
  deps: readonly unknown[],
): Query<T> {
  const [state, setState] = useState<QueryState<T>>({ status: "loading", data: undefined, error: null });
  const [attempt, setAttempt] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    const run = fetcherRef.current;
    if (!run) return;
    const ctrl = new AbortController();
    setState((s) => ({ status: "loading", data: s.data, error: null }));
    run(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setState({ status: "ready", data, error: null });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || (isApiError(err) && err.redirecting)) return;
        setState((s) => ({ status: "error", data: s.data, error: errorMessage(err) }));
      });
    return () => ctrl.abort();
  }, [...deps, attempt]);

  const reload = useCallback(() => setAttempt((a) => a + 1), []);
  const setData = useCallback((data: T) => setState({ status: "ready", data, error: null }), []);
  return { ...state, reload, setData } as Query<T>;
}

/** Reads and writes a single URL search parameter without a Suspense boundary. */
export function useSearchParamState(name: string): [string, (value: string) => void] {
  const [value, setValue] = useState("");
  useEffect(() => {
    setValue(new URLSearchParams(window.location.search).get(name) ?? "");
  }, [name]);
  const update = useCallback(
    (next: string) => {
      setValue(next);
      const url = new URL(window.location.href);
      if (next) url.searchParams.set(name, next);
      else url.searchParams.delete(name);
      window.history.replaceState(window.history.state, "", url);
    },
    [name],
  );
  return [value, update];
}
