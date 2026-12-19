// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyReply, FastifyRequest } from "fastify";
import { withTenant, type Sql, type Tx } from "@os/db";
import type { SessionRow } from "../auth/sessions";
import {
  type Action,
  type Principal,
  type Role,
  type Scopes,
  PolicyError,
  authorize,
} from "../policy/policy";
import { type AuditEvent, writeAudit } from "./audit";
import type { Config } from "../config";

declare module "fastify" {
  interface FastifyRequest {
    session: SessionRow | null;
    principal: Principal | null;
  }
  interface FastifyInstance {
    sql: Sql;
    config: Config;
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const notFound = () => new HttpError(404, "not_found", "Not found");
export const badRequest = (message: string, code = "bad_request") => new HttpError(400, code, message);
export const conflict = (message: string, code = "conflict") => new HttpError(409, code, message);

/** Build the principal for the session's active organization (null if no usable membership). */
export async function loadPrincipal(sql: Sql, session: SessionRow): Promise<Principal | null> {
  if (session.kind !== "full" || !session.active_org_id) return null;
  const rows = await withTenant(
    sql,
    { orgId: session.active_org_id, userId: session.user_id },
    (tx) =>
      tx<{ role: Role; scopes_json: Scopes; contact_id: string | null; mfa_enrolled: boolean }[]>`
      SELECT m.role, m.scopes_json, m.contact_id,
             (u.totp_enabled_at IS NOT NULL OR EXISTS (SELECT 1 FROM webauthn_credentials w WHERE w.user_id = u.id)) AS mfa_enrolled
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.user_id = ${session.user_id} AND m.organization_id = ${session.active_org_id} AND m.disabled_at IS NULL`,
  );
  const m = rows[0];
  if (!m) return null;
  return {
    userId: session.user_id,
    organizationId: session.active_org_id,
    role: m.role,
    scopes: m.scopes_json ?? {},
    contactId: m.contact_id,
    mfaVerified: session.mfa_verified_at !== null,
    mfaEnrolled: m.mfa_enrolled,
    stepUpAt: session.step_up_at,
    stepUpMfaAt: session.step_up_mfa_at,
  };
}

export function auditCtx(req: FastifyRequest, p: Principal) {
  return {
    organizationId: p.organizationId,
    actorUserId: p.userId,
    ip: req.ip ?? null,
    userAgent: req.headers["user-agent"] ?? null,
  };
}

/** Authorize and run a read in the tenant context. `audit` is optional (e.g. read_sensitive). */
export async function read<T>(
  req: FastifyRequest,
  action: Action,
  fn: (tx: Tx, p: Principal, audit: (e: AuditEvent) => Promise<void>) => Promise<T>,
): Promise<T> {
  const p = req.principal;
  authorize(p, action);
  return withTenant(req.server.sql, { orgId: p.organizationId, userId: p.userId }, (tx) =>
    fn(tx, p, (e) => writeAudit(tx, auditCtx(req, p), e)),
  );
}

/**
 * Authorize and run a mutation in one tenant transaction. The handler must record exactly one audit
 * entry (PLT-04 AC: every mutation endpoint produces exactly one entry); otherwise the transaction is
 * rolled back and the request fails, so a missing audit call can never ship silently.
 */
export async function mutate<T>(
  req: FastifyRequest,
  action: Action,
  fn: (tx: Tx, p: Principal, audit: (e: AuditEvent) => Promise<void>) => Promise<T>,
): Promise<T> {
  const p = req.principal;
  authorize(p, action);
  return withTenant(req.server.sql, { orgId: p.organizationId, userId: p.userId }, async (tx) => {
    let count = 0;
    const result = await fn(tx, p, async (e) => {
      count++;
      if (count > 1) throw new Error(`Mutation for ${action} wrote more than one audit entry`);
      await writeAudit(tx, auditCtx(req, p), e);
    });
    if (count !== 1) throw new Error(`Mutation for ${action} did not write an audit entry`);
    return result;
  });
}

export function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof PolicyError) {
    const status = err.code === "not_found" ? 404 : 403;
    return reply.status(status).send({ error: { code: err.code, message: err.message } });
  }
  if (err instanceof HttpError) {
    return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
  }
  return null;
}
