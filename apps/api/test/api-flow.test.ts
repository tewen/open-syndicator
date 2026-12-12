// SPDX-License-Identifier: AGPL-3.0-only
/**
 * End-to-end API flow against Postgres: signup → MFA enforcement → TOTP enrollment → CRM with
 * encrypted tax IDs → audit-per-mutation → step-up → audit export, plus cross-tenant checks over HTTP.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createPool, migrate, withTenant, type Sql } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { totp } from "../src/auth/totp";

let app: FastifyInstance;
let sql: Sql;
const suffix = Date.now().toString(36);

beforeAll(async () => {
  await migrate(process.env.TEST_DATABASE_OWNER_URL!, () => {});
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    SESSION_SECRET: randomBytes(32).toString("base64"),
    KEK_BASE64: randomBytes(32).toString("base64"),
    HMAC_KEY_BASE64: randomBytes(32).toString("base64"),
    APP_ORIGIN: "http://localhost:3000",
    LOGIN_RATE_LIMIT: "1000",
    ALLOW_SIGNUP: "true",
  });
  sql = createPool(config.databaseUrl, { max: 4 });
  app = await buildApp({ sql, config });
});

afterAll(async () => {
  vi.useRealTimers();
  await app?.close();
  await sql?.end();
});

/** A tiny cookie jar around app.inject. */
function client() {
  let cookie = "";
  const call = async (method: string, url: string, body?: unknown): Promise<LightMyRequestResponse> => {
    const res = await app.inject({
      method: method as never,
      url,
      headers: cookie ? { cookie } : {},
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    const set = res.cookies.find((c) => c.name === "os_session");
    if (set) cookie = set.value ? `os_session=${set.value}` : "";
    return res;
  };
  return { call };
}

describe("signup setting", () => {
  it("rejects self-service signup unless ALLOW_SIGNUP=true", async () => {
    const closed = await buildApp({
      sql,
      config: loadConfig({
        DATABASE_URL: process.env.TEST_DATABASE_URL,
        SESSION_SECRET: randomBytes(32).toString("base64"),
        KEK_BASE64: randomBytes(32).toString("base64"),
        HMAC_KEY_BASE64: randomBytes(32).toString("base64"),
        APP_ORIGIN: "http://localhost:3000",
      }),
    });
    try {
      const res = await closed.inject({
        method: "POST",
        url: "/auth/signup",
        payload: {
          email: `closed-${suffix}@example.test`,
          password: "correct horse battery staple",
          displayName: "Closed",
          organizationName: "Closed Capital",
          organizationSlug: `closed-${suffix}`,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("signup_disabled");
    } finally {
      await closed.close();
    }
  });
});

async function signupWithTotp(name: string) {
  const c = client();
  const email = `${name}-${suffix}@example.test`;
  const password = "correct horse battery staple";
  let res = await c.call("POST", "/auth/signup", {
    email,
    password,
    displayName: name,
    organizationName: `${name} Capital`,
    organizationSlug: `${name}-${suffix}`,
  });
  expect(res.statusCode, res.body).toBe(201);
  // GP without MFA: blocked from admin routes until enrolled.
  res = await c.call("GET", "/v1/contacts");
  expect(res.statusCode).toBe(403);
  expect(res.json().error.code).toBe("mfa_enrollment_required");

  res = await c.call("POST", "/auth/totp/setup");
  const { secret } = res.json();
  res = await c.call("POST", "/auth/totp/enable", { code: totp(secret) });
  expect(res.statusCode).toBe(200);
  const me = (await c.call("GET", "/me")).json();
  return {
    c,
    email,
    password,
    secret,
    orgId: me.activeOrganizationId as string,
    userId: me.user.id as string,
  };
}

async function auditCount(orgId: string): Promise<number> {
  const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
  const [r] = await withTenant(
    owner,
    { orgId, userId: null },
    (tx) => tx<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE organization_id = ${orgId}`,
  );
  await owner.end();
  return r!.n;
}

describe("auth and MFA", () => {
  it("enforces MFA for GP users and supports TOTP login with replay protection", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T12:00:00Z"));
    const gp = await signupWithTotp("alpha");
    expect((await gp.c.call("GET", "/v1/contacts")).statusCode).toBe(200);
    await gp.c.call("POST", "/auth/logout");
    expect((await gp.c.call("GET", "/me")).statusCode).toBe(401);

    vi.setSystemTime(new Date("2026-03-01T12:01:00Z"));
    const c = client();
    let res = await c.call("POST", "/auth/login", { email: gp.email, password: gp.password });
    expect(res.json()).toEqual({ mfaRequired: true, mfaEnrollmentRequired: false });
    // A pending-MFA session cannot use the app.
    expect((await c.call("GET", "/v1/contacts")).statusCode).toBe(403);
    expect((await c.call("POST", "/auth/mfa/totp", { code: "000000" })).statusCode).toBe(401);
    const code = totp(gp.secret);
    res = await c.call("POST", "/auth/mfa/totp", { code });
    expect(res.statusCode).toBe(200);
    expect((await c.call("GET", "/v1/contacts")).statusCode).toBe(200);

    // Replay of the same code in a new login is rejected.
    const c2 = client();
    await c2.call("POST", "/auth/login", { email: gp.email, password: gp.password });
    expect((await c2.call("POST", "/auth/mfa/totp", { code })).statusCode).toBe(401);
    vi.useRealTimers();
  });

  it("rejects bad passwords without revealing whether the email exists", async () => {
    const c = client();
    const a = await c.call("POST", "/auth/login", { email: `nobody-${suffix}@example.test`, password: "x" });
    expect(a.statusCode).toBe(401);
    expect(a.json().error.code).toBe("invalid_credentials");
  });
});

describe("CRM, encryption and audit", () => {
  it("creates contacts and an SDIRA entity, audits each mutation exactly once, reveals tax IDs with an audit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-02T12:00:00Z"));
    const gp = await signupWithTotp("bravo");
    vi.useRealTimers();
    const before = await auditCount(gp.orgId);

    let res = await gp.c.call("POST", "/v1/contacts", {
      firstName: "Pat",
      lastName: "Investor",
      email: "pat@example.test",
      tags: ["vip"],
    });
    expect(res.statusCode).toBe(201);
    const contactId = res.json().contact.id as string;
    expect(await auditCount(gp.orgId)).toBe(before + 1);

    res = await gp.c.call("POST", "/v1/contacts", { firstName: "<script>", lastName: "X" });
    expect(res.statusCode).toBe(400);
    expect(await auditCount(gp.orgId)).toBe(before + 1);

    // SDIRA requires custodian name and tax ID.
    res = await gp.c.call("POST", "/v1/entities", { type: "sdira", legalName: "Pat IRA", contactId });
    expect(res.statusCode).toBe(400);

    res = await gp.c.call("POST", "/v1/entities", {
      type: "sdira",
      legalName: "Pat IRA",
      contactId,
      taxId: "123-45-6789",
      custodianName: "Acme Trust Co",
      custodianTaxId: "98-7654321",
      custodianAccountNumber: "IRA55501",
    });
    expect(res.statusCode).toBe(201);
    const entity = res.json().entity;
    expect(entity.taxIdMasked).toBe("***-**-6789");
    expect(entity.fboTitling).toBe("Acme Trust Co FBO Pat Investor IRA #IRA55501");
    expect(JSON.stringify(res.json())).not.toContain("123-45-6789");
    expect(await auditCount(gp.orgId)).toBe(before + 2);

    // Search by last 4 and by full tax ID (HMAC) without decrypting.
    res = await gp.c.call("GET", "/v1/entities?taxIdLast4=6789");
    expect(res.json().items.map((e: { id: string }) => e.id)).toContain(entity.id);
    res = await gp.c.call("GET", "/v1/entities?taxId=123456789");
    expect(res.json().items.map((e: { id: string }) => e.id)).toEqual([entity.id]);

    res = await gp.c.call("POST", `/v1/entities/${entity.id}/reveal-tax-id`, {});
    expect(res.json().value).toBe("123-45-6789");
    expect(await auditCount(gp.orgId)).toBe(before + 3);
    res = await gp.c.call("GET", `/v1/audit?objectId=${entity.id}`);
    expect(res.json().items.map((a: { action: string }) => a.action)).toEqual(["read_sensitive", "create"]);

    res = await gp.c.call("GET", "/v1/audit/verify");
    expect(res.json().ok).toBe(true);
  });

  it("keyset-paginates contacts", async () => {
    const gp = await signupWithTotp("charlie");
    for (let i = 0; i < 5; i++)
      await gp.c.call("POST", "/v1/contacts", { firstName: `F${i}`, lastName: "L" });
    let res = await gp.c.call("GET", "/v1/contacts?limit=2");
    const p1 = res.json();
    expect(p1.items).toHaveLength(2);
    res = await gp.c.call("GET", `/v1/contacts?limit=2&cursor=${p1.nextCursor}`);
    const p2 = res.json();
    res = await gp.c.call("GET", `/v1/contacts?limit=2&cursor=${p2.nextCursor}`);
    const p3 = res.json();
    expect([...p1.items, ...p2.items, ...p3.items].map((c: { firstName: string }) => c.firstName)).toEqual([
      "F0",
      "F1",
      "F2",
      "F3",
      "F4",
    ]);
    expect(p3.nextCursor).toBeNull();
  });

  it("requires step-up for audit export", async () => {
    const gp = await signupWithTotp("delta");
    // Enrollment counted as a step-up; age it past 5 minutes.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
    let res = await gp.c.call("GET", "/v1/audit/export.csv");
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("step_up_required");
    vi.useRealTimers();
    await sql`UPDATE sessions SET step_up_at = now() - interval '6 minutes' WHERE user_id = ${gp.userId}`;
    res = await gp.c.call("GET", "/v1/audit/export.csv");
    expect(res.statusCode).toBe(403);
    res = await gp.c.call("POST", "/auth/step-up", { password: gp.password });
    expect(res.statusCode).toBe(200);
    res = await gp.c.call("GET", "/v1/audit/export.csv");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body.split("\r\n")[0]).toContain("seq,at,actor_user_id");
  });
});

describe("tenant isolation over HTTP", () => {
  it("org B cannot read or reveal org A objects (404, not 403)", async () => {
    const a = await signupWithTotp("echo");
    const b = await signupWithTotp("foxtrot");
    let res = await a.c.call("POST", "/v1/contacts", { firstName: "Only", lastName: "A" });
    const contactId = res.json().contact.id;
    res = await a.c.call("POST", "/v1/entities", {
      type: "individual",
      legalName: "Only A",
      contactId,
      taxId: "111-22-3333",
    });
    const entityId = res.json().entity.id;

    expect((await b.c.call("GET", `/v1/contacts/${contactId}`)).statusCode).toBe(404);
    expect((await b.c.call("PATCH", `/v1/contacts/${contactId}`, { firstName: "Hacked" })).statusCode).toBe(
      404,
    );
    expect((await b.c.call("POST", `/v1/entities/${entityId}/reveal-tax-id`, {})).statusCode).toBe(404);
    expect((await b.c.call("GET", "/v1/entities?taxId=111223333")).json().items).toEqual([]);
    expect((await b.c.call("POST", "/session/organization", { organizationId: a.orgId })).statusCode).toBe(
      404,
    );
  });
});
