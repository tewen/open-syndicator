import { randomBytes } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import { createPool, migrate, type Sql } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { totp } from "../src/auth/totp";

export interface TestEnv {
  app: FastifyInstance;
  sql: Sql;
  close: () => Promise<void>;
}

export async function buildTestApp(): Promise<TestEnv> {
  await migrate(process.env.TEST_DATABASE_OWNER_URL!, () => {});
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    SESSION_SECRET: randomBytes(32).toString("base64"),
    KEK_BASE64: randomBytes(32).toString("base64"),
    HMAC_KEY_BASE64: randomBytes(32).toString("base64"),
    APP_ORIGIN: "http://localhost:3000",
    LOGIN_RATE_LIMIT: "1000",
  });
  const sql = createPool(config.databaseUrl, { max: 4 });
  const app = await buildApp({ sql, config });
  return {
    app,
    sql,
    close: async () => {
      await app.close();
      await sql.end();
    },
  };
}

export type Client = ReturnType<typeof client>;

/** A cookie jar around app.inject. */
export function client(app: FastifyInstance) {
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
  /** Call and assert the status, returning parsed JSON. */
  const ok = async (method: string, url: string, body?: unknown, status = 200) => {
    const res = await call(method, url, body);
    expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(status);
    return res.json();
  };
  return { call, ok };
}

let seq = 0;
export const uniq = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export async function gpWithMfa(app: FastifyInstance, name = uniq("gp")) {
  const c = client(app);
  const email = `${name}@example.test`;
  const password = "correct horse battery staple";
  await c.ok(
    "POST",
    "/auth/signup",
    { email, password, displayName: name, organizationName: `${name} Capital`, organizationSlug: name },
    201,
  );
  const { secret } = await c.ok("POST", "/auth/totp/setup");
  await c.ok("POST", "/auth/totp/enable", { code: totp(secret) });
  const me = await c.ok("GET", "/me");
  return {
    c,
    email,
    password,
    secret,
    orgId: me.activeOrganizationId as string,
    userId: me.user.id as string,
    slug: name,
  };
}

/** Invite a contact to the LP portal and accept as a new user. Returns the LP's client. */
export async function inviteLp(app: FastifyInstance, gp: Client, contactId: string, email: string) {
  const { devToken } = await gp.ok("POST", "/v1/invitations", { email, role: "lp_investor", contactId }, 201);
  const lp = client(app);
  await lp.ok("POST", "/auth/invitations/accept", {
    token: devToken,
    password: "lp password long enough",
    displayName: "LP",
  });
  return lp;
}

/** Fund with one class owning 100% at $1.00/unit and a 506(b) private offering. */
export async function fundAndOffering(
  gp: Client,
  opts: { exemption?: "506b" | "506c"; status?: string } = {},
) {
  const { fund } = await gp.ok("POST", "/v1/funds", { name: "Fund I" }, 201);
  const { class: cls } = await gp.ok(
    "POST",
    `/v1/funds/${fund.id}/classes`,
    { name: "Class A", unitPriceCents: "100", classOwnershipPct: "1" },
    201,
  );
  const { offering } = await gp.ok(
    "POST",
    "/v1/offerings",
    {
      fundId: fund.id,
      slug: uniq("deal"),
      name: "Main St",
      exemption: opts.exemption ?? "506b",
      status: opts.status ?? "private",
      minInvestmentCents: "5000000",
    },
    201,
  );
  return { fund, cls, offering };
}
