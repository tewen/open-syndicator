// SPDX-License-Identifier: AGPL-3.0-only
/** The operator's console: configured by environment, creates organizations, sees no tenant data. */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, type Sql } from "@os/db";
import { buildApp } from "../src/app";
import { passwordResetToken } from "../src/auth/passwordReset";
import { loadConfig } from "../src/config";
import { type TestEnv, buildTestApp, client, gpWithMfa, uniq } from "./helpers";

const CREDS = { username: "operator", password: "a long operator password" };

let env: TestEnv;
let app: FastifyInstance;
let owner: Sql;
beforeAll(async () => {
  env = await buildTestApp();
  // Signup off, as in production.
  app = await buildApp({
    sql: env.sql,
    store: env.store,
    config: { ...env.config, allowSignup: false, superAdmin: CREDS },
  });
  owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.end();
  await app?.close();
  await env?.close();
});

/** The super admin cookie is separate from the session cookie, so carry it by hand. */
async function signIn(target = app) {
  const res = await target.inject({ method: "POST", url: "/super-admin/login", payload: CREDS });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = res.cookies.find((c) => c.name === "os_super_admin")!;
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  return `os_super_admin=${cookie.value}`;
}
const account = (over: Record<string, string> = {}) => ({
  organizationName: "Harbor Capital",
  organizationSlug: uniq("harbor"),
  adminEmail: `${uniq("dana")}@example.test`,
  adminName: "Dana Lee",
  ...over,
});

describe("super admin", () => {
  it("creates an organization whose admin sets a password from the email and must enroll MFA", async () => {
    const cookie = await signIn();
    const body = account();
    const create = (payload: object) =>
      app.inject({ method: "POST", url: "/super-admin/organizations", headers: { cookie }, payload });
    const res = await create(body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().existingUser).toBe(false);

    const list = await app.inject({ url: "/super-admin/organizations", headers: { cookie } });
    expect(list.json().items[0]).toMatchObject({
      name: "Harbor Capital",
      slug: body.organizationSlug,
      adminEmails: [body.adminEmail],
    });
    const taken = await create(account({ organizationSlug: body.organizationSlug }));
    expect(taken.json().error.code).toBe("slug_taken");

    const [mail] = await owner<{ data_json: { resetId: string } }[]>`
      SELECT data_json FROM email_outbox WHERE to_email = ${body.adminEmail} AND template = 'account_ready'`;
    const c = client(app);
    await c.ok("POST", "/auth/password/reset", {
      token: passwordResetToken(env.config.sessionSecret, mail!.data_json.resetId),
      password: "the admin's own password",
    });
    const login = await c.ok("POST", "/auth/login", {
      email: body.adminEmail,
      password: "the admin's own password",
    });
    expect(login).toEqual({ mfaRequired: false, mfaEnrollmentRequired: true });
    expect((await c.call("GET", "/v1/funds")).json().error.code).toBe("mfa_enrollment_required");

    const [entry] = await owner<{ actor_user_id: string | null; field_diffs_json: { via: string } }[]>`
      SELECT actor_user_id, field_diffs_json FROM audit_log
      WHERE organization_id = ${res.json().organizationId} AND object_type = 'organization'`;
    expect(entry).toMatchObject({ actor_user_id: null, field_diffs_json: { via: "super_admin" } });
  });

  it("adds an existing user without touching their password", async () => {
    const gp = await gpWithMfa(env.app);
    const res = await app.inject({
      method: "POST",
      url: "/super-admin/organizations",
      headers: { cookie: await signIn() },
      payload: account({ adminEmail: gp.email }),
    });
    expect(res.json().existingUser).toBe(true);
    expect((await gp.c.ok("GET", "/me")).memberships).toHaveLength(2);
    const [mail] = await owner`
      SELECT data_json FROM email_outbox WHERE to_email = ${gp.email} AND template = 'account_ready'`;
    expect(mail!.data_json).toEqual({});
  });

  it("rejects bad credentials, other sessions, forged cookies and cookies from old credentials", async () => {
    for (const payload of [
      { ...CREDS, password: "wrong" },
      { ...CREDS, username: "Operator" },
    ])
      expect((await app.inject({ method: "POST", url: "/super-admin/login", payload })).statusCode).toBe(401);
    const cookie = await signIn();
    const status = async (target: FastifyInstance, c: string) =>
      (await target.inject({ url: "/super-admin/organizations", headers: { cookie: c } })).statusCode;
    expect(await status(app, cookie)).toBe(200);
    expect(await status(app, `${cookie}x`)).toBe(401);
    expect((await (await gpWithMfa(env.app)).c.call("GET", "/super-admin/organizations")).statusCode).toBe(
      404,
    );
    // The super admin has no tenant access.
    expect((await app.inject({ url: "/v1/funds", headers: { cookie } })).statusCode).toBe(403);

    const rotated = await buildApp({
      sql: env.sql,
      store: env.store,
      config: { ...env.config, superAdmin: { ...CREDS, password: "another long password" } },
    });
    expect(await status(rotated, cookie)).toBe(401);
    await rotated.close();
  });

  it("is off when unset, and refuses a half-configured or weak setup", async () => {
    const res = await env.app.inject({ method: "POST", url: "/super-admin/login", payload: CREDS });
    expect(res.statusCode).toBe(404);
    const base = {
      DATABASE_URL: "postgres://x",
      SESSION_SECRET: Buffer.alloc(32).toString("base64"),
      KEK_BASE64: Buffer.alloc(32).toString("base64"),
      HMAC_KEY_BASE64: Buffer.alloc(32).toString("base64"),
    };
    expect(loadConfig({ ...base, SUPER_ADMIN_USERNAME: "", SUPER_ADMIN_PASSWORD: "" }).superAdmin).toBeNull();
    expect(() => loadConfig({ ...base, SUPER_ADMIN_USERNAME: "op" })).toThrow(/both/);
    expect(() => loadConfig({ ...base, SUPER_ADMIN_USERNAME: "op", SUPER_ADMIN_PASSWORD: "short" })).toThrow(
      /at least 16/,
    );
  });
});
