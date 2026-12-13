// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import { createPool, migrate, type Sql } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { totp } from "../src/auth/totp";
import { MemoryObjectStore } from "../src/integrations/storage";
import type { Config } from "../src/config";

export interface TestEnv {
  store: MemoryObjectStore;
  config: Config;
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
    ALLOW_SIGNUP: "true",
  });
  const sql = createPool(config.databaseUrl, { max: 4 });
  const store = new MemoryObjectStore();
  const app = await buildApp({ sql, config, store });
  return {
    app,
    sql,
    store,
    config,
    close: async () => {
      await app.close();
      await sql.end();
    },
  };
}

export type Client = ReturnType<typeof client>;

/** Objects keyed by data rather than API field names (DB columns in audit diffs, CSV fields). */
const DATA_KEYED = new Set(["diffs", "fields"]);

/** API responses are camelCase; list any snake_case keys in a JSON body. */
export function snakeKeys(body: string): string[] {
  const bad: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, `${path}[]`));
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (/_[a-z0-9]/.test(k)) bad.push(`${path}.${k}`);
        if (!DATA_KEYED.has(k)) walk(x, `${path}.${k}`);
      }
  };
  try {
    walk(JSON.parse(body), "");
  } catch {
    return [];
  }
  return [...new Set(bad)];
}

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
    if (res.headers["content-type"]?.toString().includes("json")) {
      const bad = snakeKeys(res.body);
      expect(bad, `${method} ${url} returned snake_case keys`).toEqual([]);
    }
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

/** Seed a fund with one class (100%) and positions through the real subscription flow. */
export async function seedFund(
  env: TestEnv,
  gp: Client,
  commitments: { name: string; amountCents: string; fundedCents: string; date: string }[],
) {
  const { fund } = await gp.ok("POST", "/v1/funds", { name: "Fund" }, 201);
  const { class: cls } = await gp.ok(
    "POST",
    `/v1/funds/${fund.id}/classes`,
    { name: "A", unitPriceCents: "100", classOwnershipPct: "1" },
    201,
  );
  const { offering } = await gp.ok(
    "POST",
    "/v1/offerings",
    { fundId: fund.id, slug: uniq("o"), name: "O", status: "private" },
    201,
  );
  const positions: Record<
    string,
    { entityId: string; positionId: string; contactId: string; email: string }
  > = {};
  for (const c of commitments) {
    const { contact } = await gp.ok(
      "POST",
      "/v1/contacts",
      { firstName: c.name, lastName: "LP", email: `${uniq(c.name)}@example.test`, isSophisticated: true },
      201,
    );
    const { entity } = await gp.ok(
      "POST",
      "/v1/entities",
      { type: "individual", legalName: `${c.name} LP`, contactId: contact.id },
      201,
    );
    await gp.ok("PATCH", `/v1/contacts/${contact.id}`, { status: "investor" });
    const { subscriptionId } = await gp.ok(
      "POST",
      "/v1/subscriptions",
      {
        offeringId: offering.id,
        contactId: contact.id,
        entityId: entity.id,
        classId: cls.id,
        amountCents: c.amountCents,
      },
      201,
    );
    // Drive the GP side directly (the LP e-sign path is covered in raise-flow.test.ts).
    await forceSigned(gp, subscriptionId);
    await gp.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "countersigned" });
    await gp.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "funding_pending" });
    await gp.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, {
      to: "funded",
      fundedCents: c.fundedCents,
    });
    const acc = await gp.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, {
      to: "accepted",
      effectiveDate: c.date,
    });
    positions[c.name] = {
      entityId: entity.id,
      positionId: acc.subscription.positionId,
      contactId: contact.id,
      email: contact.email,
    };
  }
  return { fund, cls, positions };
}

/** Move an invited subscription to signed as the LP would, using owner SQL (test shortcut). */
export async function forceSigned(_gp: Client, subscriptionId: string) {
  const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
  await owner`UPDATE subscriptions SET status = 'signed', signed_at = now(), accreditation_method = 'self_cert', document_sha256 = '\\x00'
              WHERE id = ${subscriptionId}`;
  await owner`UPDATE investing_entities SET accreditation_status = 'self_certified'
              WHERE id = (SELECT entity_id FROM commitments WHERE id = (SELECT commitment_id FROM subscriptions WHERE id = ${subscriptionId}))`;
  await owner.end();
}
