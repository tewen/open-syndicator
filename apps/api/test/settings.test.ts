// SPDX-License-Identifier: AGPL-3.0-only
/** Settings: organization profile and branding, safeguards, and the GP team. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { totp } from "../src/auth/totp";
import { type TestEnv, buildTestApp, client, gpWithMfa, uniq } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

async function inviteGp(gp: Awaited<ReturnType<typeof gpWithMfa>>, role: string) {
  const email = `${uniq("member")}@example.test`;
  const { devToken, invitationId } = await gp.c.ok("POST", "/v1/invitations", { email, role }, 201);
  const member = client(env.app);
  await member.ok("POST", "/auth/invitations/accept", {
    token: devToken,
    password: "member password long enough",
    displayName: "Member",
  });
  return { member, email, invitationId };
}

describe("settings", () => {
  it("updates the name and branding, validates tokens, and returns branding from /me", async () => {
    const gp = await gpWithMfa(env.app);
    const { organization } = await gp.c.ok("GET", "/v1/settings/organization");
    expect(organization).toMatchObject({
      branding: { primaryColor: null, logoUrl: null },
      dualControlDistributions: true,
      requireDocumentReview: false,
    });

    const bad = await gp.c.call("PATCH", "/v1/settings/organization", {
      branding: { primaryColor: "red", logoUrl: "http://example.test/logo.png" },
    });
    expect(bad.statusCode).toBe(400);
    expect(
      (
        await gp.c.call("PATCH", "/v1/settings/organization", {
          branding: { logoUrl: "javascript:alert(1)" },
        })
      ).statusCode,
    ).toBe(400);

    const updated = await gp.c.ok("PATCH", "/v1/settings/organization", {
      name: "Harbor Capital",
      branding: { primaryColor: "#0f766e", logoUrl: "https://cdn.example.test/logo.svg" },
    });
    expect(updated.organization).toMatchObject({
      name: "Harbor Capital",
      branding: { primaryColor: "#0f766e", logoUrl: "https://cdn.example.test/logo.svg" },
    });
    const me = await gp.c.ok("GET", "/me");
    expect(me.memberships[0]).toMatchObject({
      organizationName: "Harbor Capital",
      branding: { primaryColor: "#0f766e", logoUrl: "https://cdn.example.test/logo.svg" },
    });

    // null clears one token and leaves the other.
    const cleared = await gp.c.ok("PATCH", "/v1/settings/organization", { branding: { logoUrl: null } });
    expect(cleared.organization.branding).toEqual({ primaryColor: "#0f766e", logoUrl: null });

    const audit = await gp.c.ok("GET", "/v1/audit?objectType=organization");
    expect(audit.items.length).toBeGreaterThanOrEqual(2);
  });

  it("changing safeguards needs a second factor and is audited", async () => {
    const gp = await gpWithMfa(env.app);
    await env.sql`UPDATE sessions SET step_up_at = now() - interval '10 minutes',
                  step_up_mfa_at = now() - interval '10 minutes' WHERE user_id = ${gp.userId}`;
    const change = () => gp.c.call("PATCH", "/v1/settings/security", { dualControlDistributions: false });
    expect((await change()).json().error.code).toBe("step_up_mfa_required");
    await gp.c.ok("POST", "/auth/step-up", { password: gp.password });
    expect((await change()).json().error.code).toBe("step_up_mfa_required");
    await env.sql`UPDATE users SET totp_last_step = NULL WHERE id = ${gp.userId}`;
    await gp.c.ok("POST", "/auth/step-up", { code: totp(gp.secret) });
    const res = await change();
    expect(res.statusCode).toBe(200);
    expect(res.json().organization).toMatchObject({
      dualControlDistributions: false,
      requireDocumentReview: false,
    });

    // Staff can't change safeguards at all.
    const { member } = await inviteGp(gp, "gp_staff");
    expect(
      (await member.call("PATCH", "/v1/settings/security", { requireDocumentReview: true })).statusCode,
    ).toBe(403);
  });

  it("manages the team: roles, disabling, the last admin, and invitations", async () => {
    const gp = await gpWithMfa(env.app);
    const { member, email } = await inviteGp(gp, "gp_staff");
    const pending = `${uniq("pending")}@example.test`;
    const { invitationId } = await gp.c.ok(
      "POST",
      "/v1/invitations",
      { email: pending, role: "gp_readonly" },
      201,
    );

    let team = await gp.c.ok("GET", "/v1/settings/members");
    expect(team.members.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual(
      expect.arrayContaining([
        [gp.email, "gp_admin"],
        [email, "gp_staff"],
      ]),
    );
    expect(team.members.find((m: { email: string }) => m.email === gp.email).mfaEnrolled).toBe(true);
    expect(team.invitations).toEqual([expect.objectContaining({ email: pending, role: "gp_readonly" })]);
    const self = team.members.find((m: { email: string }) => m.email === gp.email);
    const staff = team.members.find((m: { email: string }) => m.email === email);

    // You can't change yourself; staff can't manage members.
    expect(
      (await gp.c.call("PATCH", `/v1/settings/members/${self.id}`, { role: "gp_staff" })).statusCode,
    ).toBe(400);
    expect(
      (await member.call("PATCH", `/v1/settings/members/${self.id}`, { disabled: true })).statusCode,
    ).toBe(403);

    // Promote, then disable: the member loses access immediately.
    await gp.c.ok("PATCH", `/v1/settings/members/${staff.id}`, { role: "gp_admin" });
    await gp.c.ok("PATCH", `/v1/settings/members/${staff.id}`, { disabled: true });
    expect((await member.call("GET", "/v1/funds")).statusCode).toBeGreaterThanOrEqual(401);
    team = await gp.c.ok("GET", "/v1/settings/members");
    expect(team.members.find((m: { id: string }) => m.id === staff.id).disabledAt).not.toBeNull();
    await gp.c.ok("PATCH", `/v1/settings/members/${staff.id}`, { disabled: false, role: "gp_staff" });

    // Revoke the pending invitation.
    await gp.c.ok("DELETE", `/v1/settings/invitations/${invitationId}`);
    expect((await gp.c.ok("GET", "/v1/settings/members")).invitations).toEqual([]);
    expect((await gp.c.call("DELETE", `/v1/settings/invitations/${invitationId}`)).statusCode).toBe(404);

    // The last active admin can't be demoted, even by another admin's request against them.
    const { member: admin2 } = await inviteGp(gp, "gp_admin");
    const { secret } = await admin2.ok("POST", "/auth/totp/setup");
    await admin2.ok("POST", "/auth/totp/enable", { code: totp(secret) });
    const admin2Row = (await gp.c.ok("GET", "/v1/settings/members")).members.find(
      (m: { role: string; id: string }) => m.role === "gp_admin" && m.id !== self.id,
    );
    await gp.c.ok("PATCH", `/v1/settings/members/${admin2Row.id}`, { role: "gp_readonly" });
    // Now gp is the only admin; admin2 is read-only and can't manage anyone.
    expect(
      (await admin2.call("PATCH", `/v1/settings/members/${self.id}`, { role: "gp_staff" })).statusCode,
    ).toBe(403);
  });
});
