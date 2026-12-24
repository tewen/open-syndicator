// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { WELCOME_DAYS, createPasswordReset } from "../auth/passwordReset";
import { signValue, verifySignedValue } from "../auth/sessions";
import { writeAudit } from "../lib/audit";
import { HttpError, conflict, notFound } from "../lib/context";

/**
 * The server operator's console. Credentials come from SUPER_ADMIN_USERNAME and
 * SUPER_ADMIN_PASSWORD, not the users table. It can only list organizations and create new ones with
 * their first admin; it has no tenant context, so it can't read any organization's data. When the
 * variables are unset every route here is a 404.
 */

const COOKIE = "os_super_admin";
const SESSION_SECONDS = 60 * 60;

const sha256 = (s: string) => createHash("sha256").update(s).digest();

export async function superAdminRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { sql, config } = app;
  const creds = config.superAdmin;
  // Part of the signed cookie, so changing either variable signs the super admin out everywhere.
  const fingerprint = creds
    ? sha256(JSON.stringify([creds.username, creds.password])).toString("base64url")
    : "";
  const cookieOpts = {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "strict" as const,
    path: "/",
  };

  app.addHook("onRequest", async () => {
    if (!creds) throw notFound();
  });

  function requireSuperAdmin(req: FastifyRequest) {
    const v = verifySignedValue<{ p: string; f: string }>(config.sessionSecret, req.cookies[COOKIE]);
    if (!v || v.p !== "super_admin" || v.f !== fingerprint)
      throw new HttpError(401, "unauthenticated", "Sign in required");
  }

  r.post(
    "/super-admin/login",
    {
      config: { rateLimit: { max: config.loginRateLimit, timeWindow: "1 minute" } },
      schema: {
        body: z.object({ username: z.string().min(1).max(320), password: z.string().min(1).max(1024) }),
      },
    },
    async (req, reply) => {
      // Compare both before deciding, so the response doesn't say which one was wrong.
      const userOk = timingSafeEqual(sha256(req.body.username), sha256(creds!.username));
      const passOk = timingSafeEqual(sha256(req.body.password), sha256(creds!.password));
      if (!userOk || !passOk) {
        req.log.warn({ ip: req.ip }, "super admin sign-in failed");
        throw new HttpError(401, "invalid_credentials", "Username or password is incorrect");
      }
      req.log.info({ ip: req.ip }, "super admin signed in");
      reply.setCookie(
        COOKIE,
        signValue(config.sessionSecret, { p: "super_admin", f: fingerprint }, SESSION_SECONDS),
        { ...cookieOpts, maxAge: SESSION_SECONDS },
      );
      return { ok: true };
    },
  );

  r.post("/super-admin/logout", async (_req, reply) => {
    reply.clearCookie(COOKIE, cookieOpts);
    return { ok: true };
  });

  r.get("/super-admin/organizations", async (req) => {
    requireSuperAdmin(req);
    const rows = await sql<
      { id: string; name: string; slug: string; created_at: Date; admin_emails: string[] }[]
    >`SELECT * FROM os_list_organizations()`;
    return {
      items: rows.map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        createdAt: o.created_at,
        adminEmails: o.admin_emails,
      })),
    };
  });

  /** Create an organization and its first admin, who is emailed a link to set their own password. */
  r.post(
    "/super-admin/organizations",
    {
      schema: {
        body: z.object({
          organizationName: z.string().trim().min(1).max(200),
          organizationSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
          adminEmail: z.email().max(320),
          adminName: z.string().trim().min(1).max(200),
        }),
      },
    },
    async (req, reply) => {
      requireSuperAdmin(req);
      const b = req.body;
      try {
        const out = await sql.begin(async (tx) => {
          // One login spans organizations, so an existing user is added rather than duplicated.
          const [created] = await tx<{ id: string }[]>`
            INSERT INTO users (email, display_name) VALUES (${b.adminEmail}, ${b.adminName})
            ON CONFLICT (email_normalized) DO NOTHING RETURNING id`;
          const [user] = created
            ? [{ id: created.id, has_password: false }]
            : await tx<{ id: string; has_password: boolean }[]>`
                SELECT id, password_hash IS NOT NULL AS has_password FROM users
                WHERE email_normalized = lower(btrim(${b.adminEmail}))`;
          const [org] = await tx<{ id: string }[]>`
            SELECT os_create_organization(${b.organizationName}, ${b.organizationSlug}, ${user!.id}) AS id`;
          await tx`SELECT set_config('app.org_id', ${org!.id}, true), set_config('app.user_id', '', true)`;
          await writeAudit(
            tx,
            {
              organizationId: org!.id,
              actorUserId: null,
              ip: req.ip,
              userAgent: req.headers["user-agent"] ?? null,
            },
            {
              action: "create",
              objectType: "organization",
              objectId: org!.id,
              diffs: { name: b.organizationName, admin_email: b.adminEmail, via: "super_admin" },
            },
          );
          const data = user!.has_password
            ? {}
            : {
                resetId: await createPasswordReset(tx, {
                  userId: user!.id,
                  minutes: WELCOME_DAYS * 24 * 60,
                  ip: req.ip,
                }),
              };
          await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json)
                   VALUES (${org!.id}, ${b.adminEmail}, 'account_ready', ${tx.json(data)})`;
          return { organizationId: org!.id, existingUser: user!.has_password };
        });
        req.log.info({ organizationId: out.organizationId }, "super admin created an organization");
        return reply.status(201).send(out);
      } catch (e) {
        if ((e as { code?: string }).code === "23505")
          throw conflict("That web address is already taken", "slug_taken");
        throw e;
      }
    },
  );
}
