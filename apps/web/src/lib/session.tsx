// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  authApi,
  sessionApi,
  errorMessage,
  isApiError,
  isGpRole,
  type Membership,
  type MeResponse,
} from "./api";
import { brandingStyle, resolveBranding, type Branding } from "./branding";

export type Audience = "gp" | "lp";

interface SessionState {
  status: "loading" | "ready" | "error";
  me: MeResponse | null;
  error: string | null;
}

export interface SessionContextValue extends SessionState {
  activeMembership: Membership | null;
  branding: Branding;
  reload: () => void;
  /** Re-fetch /me in the background (e.g. after branding changes) without a loading state. */
  refresh: () => void;
  switchOrganization: (organizationId: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}

export function activeMembershipOf(me: MeResponse): Membership | null {
  return (
    me.memberships.find((m) => m.organizationId === me.activeOrganizationId) ?? me.memberships[0] ?? null
  );
}

/** Where a signed-in user should land by default. */
export function homePathFor(me: MeResponse): string {
  const m = activeMembershipOf(me);
  return m && isGpRole(m.role) ? "/app" : "/portal";
}

/**
 * Loads /me for an authenticated area, enforces the audience (GP vs LP), and exposes the active
 * organization's branding. The API remains the authority: 401/403 responses redirect via the
 * API client.
 */
export function SessionProvider({ audience, children }: { audience: Audience; children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading", me: null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    sessionApi
      .me(ctrl.signal)
      .then((me) => {
        const active = activeMembershipOf(me);
        if (audience === "gp") {
          if (!active || !isGpRole(active.role)) {
            window.location.replace("/portal");
            return;
          }
          if (!me.mfaVerified) {
            window.location.replace(`/login/mfa?next=${encodeURIComponent(window.location.pathname)}`);
            return;
          }
        }
        setState({ status: "ready", me, error: null });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || (isApiError(err) && err.redirecting)) return;
        setState({ status: "error", me: null, error: errorMessage(err) });
      });
    return () => ctrl.abort();
  }, [audience, attempt]);

  const reload = useCallback(() => {
    setState((s) => ({ ...s, status: "loading", error: null }));
    setAttempt((a) => a + 1);
  }, []);
  const refresh = useCallback(() => setAttempt((a) => a + 1), []);

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      await sessionApi.switchOrganization({ organizationId });
      // Full navigation so no data from the previous organization survives in client state.
      window.location.assign(audience === "gp" ? "/app" : "/portal");
    },
    [audience],
  );

  const signOut = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      window.location.assign("/login");
    }
  }, []);

  const value = useMemo<SessionContextValue>(() => {
    const activeMembership = state.me ? activeMembershipOf(state.me) : null;
    return {
      ...state,
      activeMembership,
      branding: resolveBranding(activeMembership?.branding, activeMembership?.organizationName),
      reload,
      refresh,
      switchOrganization,
      signOut,
    };
  }, [state, reload, refresh, switchOrganization, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Applies the active organization's branding tokens to its subtree. */
export function BrandScope({ children, className }: { children: ReactNode; className?: string }) {
  const { branding } = useSession();
  return (
    <div data-branded="" style={brandingStyle(branding)} className={className}>
      {children}
    </div>
  );
}
