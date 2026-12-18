// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Sql } from "@os/db";

/**
 * Opaque server-side sessions. The cookie holds a random 256-bit token; only its SHA-256 is stored,
 * so a database leak does not yield usable sessions.
 */

export interface SessionRow {
  id: string;
  user_id: string;
  active_org_id: string | null;
  kind: "pending_mfa" | "full";
  mfa_verified_at: Date | null;
  step_up_at: Date | null;
  /** Last step-up with a second factor (TOTP or passkey). */
  step_up_mfa_at: Date | null;
  last_seen_at: Date;
  absolute_expires_at: Date;
  idle_timeout_seconds: number;
  revoked_at: Date | null;
}

export const SESSION_COOKIE = "os_session";

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export async function createSession(
  sql: Sql,
  opts: {
    userId: string;
    kind: "pending_mfa" | "full";
    mfaVerified: boolean;
    activeOrgId: string | null;
    absoluteSeconds: number;
    idleSeconds: number;
    ip: string | null;
    userAgent: string | null;
  },
): Promise<{ token: string; session: SessionRow }> {
  const token = randomBytes(32).toString("base64url");
  const [session] = await sql<SessionRow[]>`
    INSERT INTO sessions (token_hash, user_id, kind, mfa_verified_at, step_up_at, step_up_mfa_at, active_org_id,
                          absolute_expires_at, idle_timeout_seconds, ip, user_agent)
    VALUES (${hashToken(token)}, ${opts.userId}, ${opts.kind},
            ${opts.mfaVerified ? new Date() : null}, ${opts.mfaVerified ? new Date() : null},
            ${opts.mfaVerified ? new Date() : null}, ${opts.activeOrgId},
            now() + make_interval(secs => ${opts.absoluteSeconds}), ${opts.idleSeconds}, ${opts.ip}, ${opts.userAgent})
    RETURNING *`;
  return { token, session: session! };
}

/** Load a live session and bump last_seen. Returns null if missing, revoked, idle or expired. */
export async function loadSession(sql: Sql, token: string): Promise<SessionRow | null> {
  const [s] = await sql<SessionRow[]>`
    UPDATE sessions SET last_seen_at = now()
    WHERE token_hash = ${hashToken(token)}
      AND revoked_at IS NULL
      AND absolute_expires_at > now()
      AND last_seen_at > now() - make_interval(secs => idle_timeout_seconds)
    RETURNING *`;
  return s ?? null;
}

/**
 * Rotate the session token on privilege change (login → MFA complete, org switch): the old token
 * stops working and a new one is issued for the same session (spec PLT-02 Sec).
 */
export async function rotateSession(
  sql: Sql,
  sessionId: string,
  changes: Partial<Pick<SessionRow, "kind" | "active_org_id" | "idle_timeout_seconds">> & {
    mfaVerified?: boolean;
    /** A second factor (TOTP or passkey) was just verified: counts as a step-up of either kind. */
    stepUp?: boolean;
  },
): Promise<{ token: string; session: SessionRow }> {
  const token = randomBytes(32).toString("base64url");
  const [session] = await sql<SessionRow[]>`
    UPDATE sessions SET
      token_hash = ${hashToken(token)},
      kind = coalesce(${changes.kind ?? null}, kind),
      active_org_id = CASE WHEN ${changes.active_org_id !== undefined} THEN ${changes.active_org_id ?? null}::uuid ELSE active_org_id END,
      idle_timeout_seconds = coalesce(${changes.idle_timeout_seconds ?? null}, idle_timeout_seconds),
      mfa_verified_at = CASE WHEN ${changes.mfaVerified ?? false} THEN now() ELSE mfa_verified_at END,
      step_up_at = CASE WHEN ${changes.stepUp ?? false} THEN now() ELSE step_up_at END,
      step_up_mfa_at = CASE WHEN ${changes.stepUp ?? false} THEN now() ELSE step_up_mfa_at END,
      last_seen_at = now()
    WHERE id = ${sessionId} AND revoked_at IS NULL
    RETURNING *`;
  if (!session) throw new Error("Session not found");
  return { token, session };
}

/** Record a step-up. `mfa`: verified with a second factor rather than the password. */
export async function markStepUp(sql: Sql, sessionId: string, opts: { mfa: boolean }): Promise<void> {
  await sql`UPDATE sessions SET step_up_at = now(),
              step_up_mfa_at = CASE WHEN ${opts.mfa} THEN now() ELSE step_up_mfa_at END
            WHERE id = ${sessionId}`;
}

export async function revokeSession(sql: Sql, sessionId: string): Promise<void> {
  await sql`UPDATE sessions SET revoked_at = now() WHERE id = ${sessionId} AND revoked_at IS NULL`;
}

/** Revoke all of a user's sessions, optionally except one (password or MFA change). */
export async function revokeUserSessions(sql: Sql, userId: string, exceptSessionId?: string): Promise<void> {
  await sql`UPDATE sessions SET revoked_at = now()
            WHERE user_id = ${userId} AND revoked_at IS NULL AND id IS DISTINCT FROM ${exceptSessionId ?? null}::uuid`;
}

/** Signed, short-lived value for stateless data such as a WebAuthn challenge before login. */
export function signValue(secret: Buffer, payload: object, ttlSeconds: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlSeconds * 1000 })).toString(
    "base64url",
  );
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function verifySignedValue<T>(secret: Buffer, value: string | undefined): T | null {
  if (!value) return null;
  const [body, mac] = value.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const parsed = JSON.parse(Buffer.from(body, "base64url").toString()) as T & { exp: number };
  return parsed.exp > Date.now() ? parsed : null;
}
