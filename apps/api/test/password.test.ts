// SPDX-License-Identifier: AGPL-3.0-only
/** PLT-02 password reset by email and password change, including what they must not allow. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, type Sql } from "@os/db";
import { passwordResetToken } from "../src/auth/passwordReset";
import { type TestEnv, buildTestApp, client, gpWithMfa } from "./helpers";

let env: TestEnv;
let owner: Sql;
beforeAll(async () => {
  env = await buildTestApp();
  owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.end();
  await env?.close();
});

const NEW = "a brand new long password";

const mail = (email: string, template: string) => owner<{ data_json: { resetId?: string } }[]>`
  SELECT data_json FROM email_outbox WHERE to_email = ${email} AND template = ${template} ORDER BY created_at`;

async function requestToken(email: string) {
  await client(env.app).ok("POST", "/auth/password/forgot", { email });
  const rows = await mail(email, "password_reset");
  return passwordResetToken(env.config.sessionSecret, rows.at(-1)!.data_json.resetId!);
}

describe("password reset", () => {
  it("sets a new password once, signs out every session, and still needs the second factor", async () => {
    const gp = await gpWithMfa(env.app);
    const token = await requestToken(gp.email);
    // The queued email holds only the id, never a usable token.
    expect(JSON.stringify(await mail(gp.email, "password_reset"))).not.toContain(token.split(".")[1]);

    // A lockout from guessing is cleared by the reset.
    await owner`UPDATE users SET failed_login_count = 9, locked_until = now() + interval '1 hour' WHERE id = ${gp.userId}`;
    const c = client(env.app);
    await c.ok("POST", "/auth/password/reset", { token, password: NEW });
    expect((await gp.c.call("GET", "/me")).statusCode).toBe(401);
    expect((await c.call("GET", "/me")).statusCode).toBe(401);

    const again = await c.call("POST", "/auth/password/reset", { token, password: `${NEW} 2` });
    expect(again.json().error.code).toBe("reset_invalid");
    const old = await c.call("POST", "/auth/login", { email: gp.email, password: gp.password });
    expect(old.statusCode).toBe(401);
    expect(await c.ok("POST", "/auth/login", { email: gp.email, password: NEW })).toMatchObject({
      mfaRequired: true,
    });
    expect(await mail(gp.email, "password_changed")).toHaveLength(1);
  });

  it("rejects forged, expired and superseded links, and short passwords", async () => {
    const gp = await gpWithMfa(env.app);
    const first = await requestToken(gp.email);
    const second = await requestToken(gp.email);
    const reset = async (token: string, password = NEW) =>
      (await client(env.app).call("POST", "/auth/password/reset", { token, password })).json().error?.code;

    const forged = passwordResetToken(Buffer.alloc(32, 7), first.split(".")[0]!);
    expect(await reset(forged)).toBe("reset_invalid");
    expect(await reset("nonsense")).toBe("reset_invalid");
    expect(await reset(first, "short")).toBe("validation_error");
    await owner`UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE id = ${first.split(".")[0]!}`;
    expect(await reset(first)).toBe("reset_invalid");
    const third = await requestToken(gp.email);
    expect(await reset(second)).toBeUndefined();
    expect(await reset(third)).toBe("reset_invalid");
  });

  it("answers the same for unknown emails and caps the emails sent", async () => {
    const gp = await gpWithMfa(env.app);
    const c = client(env.app);
    const unknown = await c.ok("POST", "/auth/password/forgot", { email: "nobody@example.test" });
    for (let i = 0; i < 5; i++)
      expect(await c.ok("POST", "/auth/password/forgot", { email: gp.email })).toEqual(unknown);
    expect(await mail(gp.email, "password_reset")).toHaveLength(3);
    expect(await mail("nobody@example.test", "password_reset")).toHaveLength(0);
  });
});

describe("password change", () => {
  it("needs the current password, keeps this session and signs out the others", async () => {
    const gp = await gpWithMfa(env.app);
    const other = client(env.app);
    await other.ok("POST", "/auth/login", { email: gp.email, password: gp.password });
    const outstanding = await requestToken(gp.email);

    const change = (currentPassword: string, newPassword: string) =>
      gp.c.call("POST", "/auth/password/change", { currentPassword, newPassword });
    expect((await change("not my password", NEW)).json().error.code).toBe("wrong_password");
    expect((await change(gp.password, gp.password)).json().error.code).toBe("same_password");
    expect((await change(gp.password, NEW)).statusCode).toBe(200);

    expect((await gp.c.ok("GET", "/me")).mfaVerified).toBe(true);
    const [live] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sessions WHERE user_id = ${gp.userId} AND revoked_at IS NULL`;
    expect(live!.n).toBe(1);
    const late = await client(env.app).call("POST", "/auth/password/reset", {
      token: outstanding,
      password: NEW,
    });
    expect(late.json().error.code).toBe("reset_invalid");
    expect((await client(env.app).call("POST", "/auth/password/change", {})).statusCode).toBe(400);
    const anonymous = await client(env.app).call("POST", "/auth/password/change", {
      currentPassword: NEW,
      newPassword: `${NEW} 2`,
    });
    expect(anonymous.statusCode).toBe(401);
  });
});
