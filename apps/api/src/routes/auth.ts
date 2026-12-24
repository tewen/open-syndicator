// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { withTenant, type Sql } from "@os/db";
import {
  MIN_PASSWORD_LENGTH,
  dummyVerify,
  hashPassword,
  lockoutSeconds,
  verifyPassword,
} from "../auth/password";
import {
  MAX_RESETS_PER_HOUR,
  RESET_MINUTES,
  createPasswordReset,
  verifyPasswordResetToken,
} from "../auth/passwordReset";
import {
  SESSION_COOKIE,
  type SessionRow,
  createSession,
  hashToken,
  markStepUp,
  revokeSession,
  revokeUserSessions,
  rotateSession,
  signValue,
  verifySignedValue,
} from "../auth/sessions";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../auth/totp";
import { HttpError, badRequest } from "../lib/context";
import { writeAudit } from "../lib/audit";
import { isGpRole, type Role } from "../policy/policy";

interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  password_hash: string | null;
  totp_secret_enc: Buffer | null;
  totp_pending_secret_enc: Buffer | null;
  totp_enabled_at: Date | null;
  totp_last_step: bigint | null;
  failed_login_count: number;
  locked_until: Date | null;
  webauthn_user_handle: Buffer;
}

interface MembershipSummary {
  organization_id: string;
  organization_name: string;
  slug: string;
  branding_json: Record<string, unknown> | null;
  role: Role;
}

const CHALLENGE_COOKIE = "os_webauthn";
// TOTP secrets are encrypted with a fixed "user" context rather than an org, since users are global.
const USER_AAD = "00000000-0000-0000-0000-000000000000";

const credentialsSchema = z.object({ email: z.email().max(320), password: z.string().min(1).max(1024) });

export async function authRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { sql, config } = app;
  // Keyed by IP and the submitted email, so one attacker can't lock out every account from one IP
  // and one account can't be brute-forced from many requests (spec §6.1 item 10).
  const loginLimit = {
    config: {
      rateLimit: {
        max: config.loginRateLimit,
        timeWindow: "1 minute",
        hook: "preHandler" as const,
        keyGenerator: (req: FastifyRequest) => {
          const email = (req.body as { email?: unknown } | undefined)?.email;
          return `${req.ip}|${typeof email === "string" ? email.trim().toLowerCase() : ""}`;
        },
      },
    },
  };

  function setSessionCookie(reply: FastifyReply, token: string) {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: config.absoluteSeconds,
    });
  }

  async function memberships(userId: string): Promise<MembershipSummary[]> {
    return withTenant(
      sql,
      { orgId: null, userId },
      (tx) =>
        tx<MembershipSummary[]>`
        SELECT m.organization_id, o.name AS organization_name, o.slug, o.branding_json, m.role
        FROM memberships m JOIN LATERAL os_resolve_org_by_id(m.organization_id) o ON true
        WHERE m.user_id = ${userId} AND m.disabled_at IS NULL ORDER BY o.name`,
    );
  }

  async function mfaEnrolled(userId: string): Promise<boolean> {
    const [row] = await sql<{ enrolled: boolean }[]>`
      SELECT (u.totp_enabled_at IS NOT NULL OR EXISTS (SELECT 1 FROM webauthn_credentials w WHERE w.user_id = u.id)) AS enrolled
      FROM users u WHERE u.id = ${userId}`;
    return row?.enrolled ?? false;
  }

  /** Audit a security event into each organization the user belongs to. */
  async function auditUserEvent(
    req: FastifyRequest,
    userId: string,
    action: string,
    diffs: Record<string, unknown> = {},
  ) {
    for (const m of await memberships(userId)) {
      await withTenant(sql, { orgId: m.organization_id, userId }, (tx) =>
        writeAudit(
          tx,
          {
            organizationId: m.organization_id,
            actorUserId: userId,
            ip: req.ip,
            userAgent: req.headers["user-agent"] ?? null,
          },
          { action, objectType: "user", objectId: userId, diffs },
        ),
      );
    }
  }

  /**
   * Queue an account email. The outbox is per organization, so it goes out in the name of the user's
   * first one; a user with no active membership has nothing to sign in to and gets no email.
   */
  async function emailUser(userId: string, email: string, template: string, data: Record<string, string>) {
    const [m] = await memberships(userId);
    if (!m) return;
    await withTenant(
      sql,
      { orgId: m.organization_id, userId },
      (tx) => tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json)
                 VALUES (${m.organization_id}, ${email}, ${template}, ${tx.json(data)})`,
    );
  }

  function idleFor(ms: MembershipSummary[]): number {
    return ms.some((m) => isGpRole(m.role)) ? config.gpIdleSeconds : config.lpIdleSeconds;
  }

  async function startFullSession(
    req: FastifyRequest,
    reply: FastifyReply,
    userId: string,
    mfaVerified: boolean,
  ) {
    const ms = await memberships(userId);
    const { token } = await createSession(sql, {
      userId,
      kind: "full",
      mfaVerified,
      activeOrgId: ms[0]?.organization_id ?? null,
      absoluteSeconds: config.absoluteSeconds,
      idleSeconds: idleFor(ms),
      ip: req.ip,
      userAgent: req.headers["user-agent"] ?? null,
    });
    setSessionCookie(reply, token);
  }

  function requireSession(req: FastifyRequest, kind?: SessionRow["kind"]): SessionRow {
    if (!req.session) throw new HttpError(401, "unauthenticated", "Sign in required");
    if (kind && req.session.kind !== kind) throw new HttpError(403, "forbidden", "Wrong session state");
    return req.session;
  }

  // ---- Sign up: creates a user and their GP organization -------------------------------------
  r.post(
    "/auth/signup",
    {
      ...loginLimit,
      schema: {
        body: credentialsSchema.extend({
          password: z.string().min(MIN_PASSWORD_LENGTH).max(1024),
          displayName: z.string().min(1).max(200),
          organizationName: z.string().min(1).max(200),
          organizationSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
        }),
      },
    },
    async (req, reply) => {
      if (!config.allowSignup)
        throw new HttpError(403, "signup_disabled", "Signup is disabled on this server");
      const b = req.body;
      const passwordHash = await hashPassword(b.password);
      try {
        await sql.begin(async (tx) => {
          const [u] = await tx<{ id: string }[]>`
            INSERT INTO users (email, display_name, password_hash) VALUES (${b.email}, ${b.displayName}, ${passwordHash}) RETURNING id`;
          const [o] = await tx<
            { id: string }[]
          >`SELECT os_create_organization(${b.organizationName}, ${b.organizationSlug}, ${u!.id}) AS id`;
          await tx`SELECT set_config('app.org_id', ${o!.id}, true), set_config('app.user_id', ${u!.id}, true)`;
          await writeAudit(
            tx,
            {
              organizationId: o!.id,
              actorUserId: u!.id,
              ip: req.ip,
              userAgent: req.headers["user-agent"] ?? null,
            },
            {
              action: "create",
              objectType: "organization",
              objectId: o!.id,
              diffs: { name: b.organizationName },
            },
          );
        });
      } catch (e) {
        if ((e as { code?: string }).code === "23505")
          throw new HttpError(409, "conflict", "Email or organization slug is taken");
        throw e;
      }
      const [u] = await sql<
        { id: string }[]
      >`SELECT id FROM users WHERE email_normalized = lower(btrim(${b.email}))`;
      await startFullSession(req, reply, u!.id, false);
      return reply.status(201).send({ mfaRequired: false, mfaEnrollmentRequired: true });
    },
  );

  // ---- Password login --------------------------------------------------------------------------
  r.post("/auth/login", { ...loginLimit, schema: { body: credentialsSchema } }, async (req, reply) => {
    const { email, password } = req.body;
    const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE email_normalized = lower(btrim(${email}))`;
    const invalid = () => new HttpError(401, "invalid_credentials", "Email or password is incorrect");
    if (!u || !u.password_hash) {
      await dummyVerify(password);
      throw invalid();
    }
    if (u.locked_until && u.locked_until > new Date()) {
      throw new HttpError(429, "locked", "Too many failed attempts. Try again later.");
    }
    if (!(await verifyPassword(u.password_hash, password))) {
      const failed = u.failed_login_count + 1;
      const lock = lockoutSeconds(failed);
      await sql`UPDATE users SET failed_login_count = ${failed},
                locked_until = ${lock ? new Date(Date.now() + lock * 1000) : null} WHERE id = ${u.id}`;
      throw invalid();
    }
    await sql`UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ${u.id}`;

    const ms = await memberships(u.id);
    const enrolled = await mfaEnrolled(u.id);
    const isGp = ms.some((m) => isGpRole(m.role));
    if (enrolled) {
      // Second factor required before the session becomes usable.
      const { token } = await createSession(sql, {
        userId: u.id,
        kind: "pending_mfa",
        mfaVerified: false,
        activeOrgId: null,
        absoluteSeconds: 10 * 60,
        idleSeconds: 10 * 60,
        ip: req.ip,
        userAgent: req.headers["user-agent"] ?? null,
      });
      setSessionCookie(reply, token);
      return { mfaRequired: true, mfaEnrollmentRequired: false };
    }
    await startFullSession(req, reply, u.id, false);
    await auditUserEvent(req, u.id, "login", { method: "password" });
    return { mfaRequired: false, mfaEnrollmentRequired: isGp };
  });

  // ---- Forgotten password: email a link, then set a new password with it -----------------------
  r.post(
    "/auth/password/forgot",
    { ...loginLimit, schema: { body: z.object({ email: z.email().max(320) }) } },
    async (req) => {
      const request = async () => {
        const [u] = await sql<{ id: string; email: string; recent: number }[]>`
          SELECT u.id, u.email, (SELECT count(*)::int FROM password_resets p
                                 WHERE p.user_id = u.id AND p.created_at > now() - interval '1 hour') AS recent
          FROM users u WHERE u.email_normalized = lower(btrim(${req.body.email}))`;
        if (!u || u.recent >= MAX_RESETS_PER_HOUR) return;
        const resetId = await sql.begin((tx) =>
          createPasswordReset(tx, { userId: u.id, minutes: RESET_MINUTES, ip: req.ip }),
        );
        await emailUser(u.id, u.email, "password_reset", { resetId });
      };
      // The same answer, after the same minimum time, whether or not the account exists.
      await Promise.all([request(), new Promise((done) => setTimeout(done, 250))]);
      return { ok: true };
    },
  );

  r.post(
    "/auth/password/reset",
    {
      ...loginLimit,
      schema: {
        body: z.object({
          token: z.string().max(200),
          password: z.string().min(MIN_PASSWORD_LENGTH).max(1024),
        }),
      },
    },
    async (req) => {
      const invalid = () =>
        new HttpError(400, "reset_invalid", "This link has expired or was already used. Request a new one.");
      const resetId = verifyPasswordResetToken(config.sessionSecret, req.body.token);
      if (!resetId) throw invalid();
      const passwordHash = await hashPassword(req.body.password);
      const user = await sql.begin(async (tx) => {
        const [reset] = await tx<{ user_id: string }[]>`
          UPDATE password_resets SET used_at = now()
          WHERE id = ${resetId} AND used_at IS NULL AND expires_at > now() RETURNING user_id`;
        if (!reset) throw invalid();
        const [u] = await tx<{ id: string; email: string }[]>`
          UPDATE users SET password_hash = ${passwordHash}, failed_login_count = 0, locked_until = NULL,
                 email_verified_at = coalesce(email_verified_at, now())
          WHERE id = ${reset.user_id} RETURNING id, email`;
        // Any other outstanding link stops working, and everyone signed in as this user is signed out.
        await tx`UPDATE password_resets SET used_at = now() WHERE user_id = ${u!.id} AND used_at IS NULL`;
        await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${u!.id} AND revoked_at IS NULL`;
        return u!;
      });
      await auditUserEvent(req, user.id, "update", { password: { to: "reset" } });
      await emailUser(user.id, user.email, "password_changed", {});
      // No session: they sign in with the new password, and their second factor still applies.
      return { ok: true };
    },
  );

  r.post(
    "/auth/password/change",
    {
      ...loginLimit,
      schema: {
        body: z.object({
          currentPassword: z.string().min(1).max(1024),
          newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(1024),
        }),
      },
    },
    async (req, reply) => {
      const s = requireSession(req, "full");
      const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
      if (!u!.password_hash || !(await verifyPassword(u!.password_hash, req.body.currentPassword)))
        throw new HttpError(400, "wrong_password", "Your current password is incorrect");
      if (req.body.newPassword === req.body.currentPassword)
        throw badRequest("Choose a password that's different from your current one", "same_password");
      await sql`UPDATE users SET password_hash = ${await hashPassword(req.body.newPassword)} WHERE id = ${u!.id}`;
      await sql`UPDATE password_resets SET used_at = now() WHERE user_id = ${u!.id} AND used_at IS NULL`;
      await revokeUserSessions(sql, u!.id, s.id);
      const { token } = await rotateSession(sql, s.id, {});
      setSessionCookie(reply, token);
      await auditUserEvent(req, u!.id, "update", { password: { to: "changed" } });
      await emailUser(u!.id, u!.email, "password_changed", {});
      return { ok: true };
    },
  );

  // ---- Second factor: TOTP ---------------------------------------------------------------------
  r.post(
    "/auth/mfa/totp",
    { ...loginLimit, schema: { body: z.object({ code: z.string().regex(/^\d{6}$/) }) } },
    async (req, reply) => {
      const s = requireSession(req, "pending_mfa");
      const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
      if (!u?.totp_secret_enc) throw badRequest("TOTP is not enabled");
      const secret = await config.cipher.decrypt(u.totp_secret_enc, USER_AAD);
      const step = verifyTotp(secret, req.body.code);
      if (step === null || (u.totp_last_step !== null && step <= u.totp_last_step)) {
        throw new HttpError(401, "invalid_code", "Invalid code");
      }
      await sql`UPDATE users SET totp_last_step = ${step.toString()} WHERE id = ${u.id}`;
      const ms = await memberships(u.id);
      const { token } = await rotateSession(sql, s.id, {
        kind: "full",
        mfaVerified: true,
        stepUp: true,
        active_org_id: ms[0]?.organization_id ?? null,
        idle_timeout_seconds: idleFor(ms),
      });
      await sql`UPDATE sessions SET absolute_expires_at = now() + make_interval(secs => ${config.absoluteSeconds}) WHERE id = ${s.id}`;
      setSessionCookie(reply, token);
      await auditUserEvent(req, u.id, "login", { method: "password+totp" });
      return { ok: true };
    },
  );

  // ---- TOTP enrollment -------------------------------------------------------------------------
  r.post("/auth/totp/setup", async (req) => {
    const s = requireSession(req, "full");
    const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
    if (u!.totp_enabled_at && !s.mfa_verified_at)
      throw new HttpError(403, "mfa_required", "Verify MFA first");
    const secret = generateTotpSecret();
    const enc = await config.cipher.encrypt(secret, USER_AAD);
    await sql`UPDATE users SET totp_pending_secret_enc = ${enc} WHERE id = ${s.user_id}`;
    return { secret, otpauthUri: otpauthUri(secret, u!.email) };
  });

  r.post(
    "/auth/totp/enable",
    { ...loginLimit, schema: { body: z.object({ code: z.string().regex(/^\d{6}$/) }) } },
    async (req, reply) => {
      const s = requireSession(req, "full");
      const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
      if (!u?.totp_pending_secret_enc) throw badRequest("Start TOTP setup first");
      const secret = await config.cipher.decrypt(u.totp_pending_secret_enc, USER_AAD);
      const step = verifyTotp(secret, req.body.code);
      if (step === null) throw new HttpError(401, "invalid_code", "Invalid code");
      await sql`UPDATE users SET totp_secret_enc = totp_pending_secret_enc, totp_pending_secret_enc = NULL,
                totp_enabled_at = now(), totp_last_step = ${step.toString()} WHERE id = ${u.id}`;
      // MFA change: revoke other sessions, rotate this one, and count this as MFA verification.
      await revokeUserSessions(sql, u.id, s.id);
      const { token } = await rotateSession(sql, s.id, { mfaVerified: true, stepUp: true });
      setSessionCookie(reply, token);
      await auditUserEvent(req, u.id, "update", { totp: { to: "enabled" } });
      return { ok: true };
    },
  );

  // ---- Passkeys (WebAuthn) ---------------------------------------------------------------------
  r.post("/auth/passkeys/register/options", async (req, reply) => {
    const s = requireSession(req, "full");
    const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
    if (!s.mfa_verified_at && (await mfaEnrolled(s.user_id)))
      throw new HttpError(403, "mfa_required", "Verify MFA first");
    const existing = await sql<{ credential_id: string; transports: string[] }[]>`
      SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ${s.user_id}`;
    const options = await generateRegistrationOptions({
      rpName: config.rpName,
      rpID: config.rpId,
      userName: u!.email,
      userDisplayName: u!.display_name ?? u!.email,
      userID: new Uint8Array(u!.webauthn_user_handle),
      attestationType: "none",
      excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports as never })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    reply.setCookie(
      CHALLENGE_COOKIE,
      signValue(config.sessionSecret, { c: options.challenge, u: s.user_id, p: "reg" }, 300),
      {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "strict",
        path: "/auth/passkeys",
      },
    );
    return options;
  });

  r.post(
    "/auth/passkeys/register/verify",
    { schema: { body: z.object({ response: z.any(), name: z.string().max(100).optional() }) } },
    async (req, reply) => {
      const s = requireSession(req, "full");
      const ch = verifySignedValue<{ c: string; u: string; p: string }>(
        config.sessionSecret,
        req.cookies[CHALLENGE_COOKIE],
      );
      if (!ch || ch.u !== s.user_id || ch.p !== "reg") throw badRequest("Challenge expired");
      const v = await verifyRegistrationResponse({
        response: req.body.response,
        expectedChallenge: ch.c,
        expectedOrigin: config.appOrigin,
        expectedRPID: config.rpId,
        requireUserVerification: true,
      });
      if (!v.verified) throw new HttpError(400, "verification_failed", "Passkey verification failed");
      const c = v.registrationInfo.credential;
      await sql`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, counter, transports, name)
                VALUES (${s.user_id}, ${c.id}, ${Buffer.from(c.publicKey)}, ${c.counter}, ${c.transports ?? []}, ${req.body.name ?? null})`;
      reply.clearCookie(CHALLENGE_COOKIE, { path: "/auth/passkeys" });
      await revokeUserSessions(sql, s.user_id, s.id);
      const { token } = await rotateSession(sql, s.id, { mfaVerified: true, stepUp: true });
      setSessionCookie(reply, token);
      await auditUserEvent(req, s.user_id, "update", { passkey: { to: "added" } });
      return { ok: true };
    },
  );

  // Passkey sign-in works both as a primary login (discoverable credential) and as the second factor
  // after a password. Either way user verification is required, so it satisfies MFA.
  r.post("/auth/passkeys/login/options", loginLimit, async (req, reply) => {
    const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: "required" });
    reply.setCookie(
      CHALLENGE_COOKIE,
      signValue(config.sessionSecret, { c: options.challenge, p: "auth" }, 300),
      {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "strict",
        path: "/auth/passkeys",
      },
    );
    return options;
  });

  r.post(
    "/auth/passkeys/login/verify",
    { ...loginLimit, schema: { body: z.object({ response: z.any() }) } },
    async (req, reply) => {
      const ch = verifySignedValue<{ c: string; p: string }>(
        config.sessionSecret,
        req.cookies[CHALLENGE_COOKIE],
      );
      if (!ch || ch.p !== "auth") throw badRequest("Challenge expired");
      const credId = String(req.body.response?.id ?? "");
      const [cred] = await sql<
        {
          id: string;
          user_id: string;
          credential_id: string;
          public_key: Buffer;
          counter: bigint;
          transports: string[];
        }[]
      >`
        SELECT * FROM webauthn_credentials WHERE credential_id = ${credId}`;
      if (!cred) throw new HttpError(401, "invalid_credentials", "Unknown passkey");
      if (req.session && req.session.user_id !== cred.user_id)
        throw new HttpError(401, "invalid_credentials", "Passkey does not match");
      const v = await verifyAuthenticationResponse({
        response: req.body.response,
        expectedChallenge: ch.c,
        expectedOrigin: config.appOrigin,
        expectedRPID: config.rpId,
        credential: {
          id: cred.credential_id,
          publicKey: new Uint8Array(cred.public_key),
          counter: Number(cred.counter),
          transports: cred.transports as never,
        },
        requireUserVerification: true,
      });
      if (!v.verified) throw new HttpError(401, "invalid_credentials", "Passkey verification failed");
      await sql`UPDATE webauthn_credentials SET counter = ${v.authenticationInfo.newCounter}, last_used_at = now() WHERE id = ${cred.id}`;
      reply.clearCookie(CHALLENGE_COOKIE, { path: "/auth/passkeys" });
      if (req.session) {
        // Upgrading a pending session (password + passkey) or a step-up.
        const ms = await memberships(cred.user_id);
        const { token } = await rotateSession(sql, req.session.id, {
          kind: "full",
          mfaVerified: true,
          stepUp: true,
          ...(req.session.kind === "pending_mfa"
            ? { active_org_id: ms[0]?.organization_id ?? null, idle_timeout_seconds: idleFor(ms) }
            : {}),
        });
        if (req.session.kind === "pending_mfa") {
          await sql`UPDATE sessions SET absolute_expires_at = now() + make_interval(secs => ${config.absoluteSeconds}) WHERE id = ${req.session.id}`;
        }
        setSessionCookie(reply, token);
      } else {
        await startFullSession(req, reply, cred.user_id, true);
      }
      await auditUserEvent(req, cred.user_id, "login", { method: "passkey" });
      return { ok: true };
    },
  );

  // ---- Step-up re-authentication (payments, bank changes, exports) ------------------------------
  r.post(
    "/auth/step-up",
    {
      ...loginLimit,
      schema: {
        body: z.object({
          password: z.string().max(1024).optional(),
          code: z
            .string()
            .regex(/^\d{6}$/)
            .optional(),
        }),
      },
    },
    async (req) => {
      const s = requireSession(req, "full");
      const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
      let ok = false;
      const viaCode = Boolean(req.body.code && u!.totp_secret_enc);
      if (req.body.code && u!.totp_secret_enc) {
        const step = verifyTotp(await config.cipher.decrypt(u!.totp_secret_enc, USER_AAD), req.body.code);
        ok = step !== null && (u!.totp_last_step === null || step > u!.totp_last_step);
        if (ok) await sql`UPDATE users SET totp_last_step = ${step!.toString()} WHERE id = ${u!.id}`;
      } else if (req.body.password && u!.password_hash) {
        ok = await verifyPassword(u!.password_hash, req.body.password);
      }
      if (!ok) throw new HttpError(401, "invalid_credentials", "Re-authentication failed");
      await markStepUp(sql, s.id, { mfa: viaCode });
      return { ok: true };
    },
  );

  // ---- Invitations (LP portal invites and GP teammates) ------------------------------------------
  r.get(
    "/auth/invitations/:token",
    { ...loginLimit, schema: { params: z.object({ token: z.string().min(20).max(100) }) } },
    async (req) => {
      const [inv] = await sql<{ email: string; organization_name: string; expired: boolean }[]>`
        SELECT * FROM os_peek_invitation(${hashToken(req.params.token)})`;
      if (!inv || inv.expired) throw new HttpError(404, "not_found", "Invitation not found or expired");
      return { email: inv.email, organizationName: inv.organization_name };
    },
  );

  r.post(
    "/auth/invitations/accept",
    {
      ...loginLimit,
      schema: {
        body: z.object({
          token: z.string().min(20).max(100),
          password: z.string().min(MIN_PASSWORD_LENGTH).max(1024).optional(),
          displayName: z.string().min(1).max(200).optional(),
        }),
      },
    },
    async (req, reply) => {
      const tokenHash = hashToken(req.body.token);
      const [inv] = await sql<
        { email: string; expired: boolean }[]
      >`SELECT * FROM os_peek_invitation(${tokenHash})`;
      if (!inv || inv.expired) throw new HttpError(404, "not_found", "Invitation not found or expired");
      let userId: string;
      if (req.session?.kind === "full") {
        const [u] = await sql<
          { id: string; email: string }[]
        >`SELECT id, email FROM users WHERE id = ${req.session.user_id}`;
        if (u!.email.trim().toLowerCase() !== inv.email.trim().toLowerCase()) {
          throw new HttpError(403, "email_mismatch", "This invitation was sent to a different email address");
        }
        userId = u!.id;
      } else {
        const [existing] =
          await sql`SELECT id FROM users WHERE email_normalized = lower(btrim(${inv.email}))`;
        if (existing) throw new HttpError(409, "sign_in_required", "Sign in to accept this invitation");
        if (!req.body.password) throw badRequest("Choose a password");
        const [u] = await sql<{ id: string }[]>`
          INSERT INTO users (email, display_name, password_hash, email_verified_at)
          VALUES (${inv.email}, ${req.body.displayName ?? null}, ${await hashPassword(req.body.password)}, now()) RETURNING id`;
        userId = u!.id;
      }
      const [accepted] = await sql<
        { organization_id: string; role: Role }[]
      >`SELECT * FROM os_accept_invitation(${tokenHash}, ${userId})`;
      await withTenant(sql, { orgId: accepted!.organization_id, userId }, (tx) =>
        writeAudit(
          tx,
          {
            organizationId: accepted!.organization_id,
            actorUserId: userId,
            ip: req.ip,
            userAgent: req.headers["user-agent"] ?? null,
          },
          {
            action: "create",
            objectType: "membership",
            objectId: userId,
            diffs: { role: accepted!.role, via: "invitation" },
          },
        ),
      );
      if (req.session?.kind === "full") {
        const { token } = await rotateSession(sql, req.session.id, {
          active_org_id: accepted!.organization_id,
        });
        setSessionCookie(reply, token);
      } else {
        await startFullSession(req, reply, userId, false);
        await sql`UPDATE sessions SET active_org_id = ${accepted!.organization_id} WHERE user_id = ${userId} AND revoked_at IS NULL`;
      }
      return {
        ok: true,
        organizationId: accepted!.organization_id,
        role: accepted!.role,
        mfaEnrollmentRequired: isGpRole(accepted!.role),
      };
    },
  );

  r.post("/auth/logout", async (req, reply) => {
    if (req.session) await revokeSession(sql, req.session.id);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ---- Current user and organization switching --------------------------------------------------
  r.get("/me", async (req) => {
    const s = requireSession(req, "full");
    const [u] = await sql<UserRow[]>`SELECT * FROM users WHERE id = ${s.user_id}`;
    const ms = await memberships(s.user_id);
    return {
      user: { id: u!.id, email: u!.email, displayName: u!.display_name },
      memberships: ms.map((m) => ({
        organizationId: m.organization_id,
        organizationName: m.organization_name,
        slug: m.slug,
        role: m.role,
        branding: m.branding_json ?? {},
      })),
      activeOrganizationId: s.active_org_id,
      mfaVerified: s.mfa_verified_at !== null,
      mfaEnrolled: await mfaEnrolled(s.user_id),
    };
  });

  r.post(
    "/session/organization",
    { schema: { body: z.object({ organizationId: z.uuid() }) } },
    async (req, reply) => {
      const s = requireSession(req, "full");
      const ms = await memberships(s.user_id);
      if (!ms.some((m) => m.organization_id === req.body.organizationId))
        throw new HttpError(404, "not_found", "Not found");
      const { token } = await rotateSession(sql, s.id, {
        active_org_id: req.body.organizationId,
        idle_timeout_seconds: idleFor(ms),
      });
      setSessionCookie(reply, token);
      return { ok: true };
    },
  );
}

export type { Sql };
