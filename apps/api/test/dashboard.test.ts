// SPDX-License-Identifier: AGPL-3.0-only
/** GP dashboard (QUESTIONS.md #38): totals, needs-attention items and recent activity, per scope. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@os/db";
import { totp } from "../src/auth/totp";
import { describeAudit } from "../src/routes/dashboard";
import {
  type Client,
  type TestEnv,
  buildTestApp,
  client,
  forceSigned,
  gpWithMfa,
  inviteLp,
  seedFund,
  uniq,
} from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

interface Item {
  kind: string;
  objectId: string | null;
  fundId: string | null;
  amountCents: string | null;
  count: number | null;
  canAct: boolean;
  blockedReason: string | null;
  href: string;
}

const kinds = (d: { attention: { items: Item[] } }) => d.attention.items.map((i) => i.kind);

/** Invite a GP teammate with the given role, enroll TOTP, and optionally limit them to some funds. */
async function teammate(gp: Client, role: "gp_admin" | "gp_staff" | "gp_readonly", funds?: string[]) {
  const email = `${uniq(role)}@example.test`;
  const { devToken } = await gp.ok("POST", "/v1/invitations", { email, role }, 201);
  const c = client(env.app);
  await c.ok("POST", "/auth/invitations/accept", {
    token: devToken,
    password: "teammate password long enough",
    displayName: role,
  });
  const { secret } = await c.ok("POST", "/auth/totp/setup");
  await c.ok("POST", "/auth/totp/enable", { code: totp(secret) });
  if (funds) {
    const me = await c.ok("GET", "/me");
    const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    await owner`UPDATE memberships SET scopes_json = ${owner.json({ funds })}
                WHERE user_id = ${me.user.id} AND organization_id = ${me.activeOrganizationId}`;
    await owner.end();
  }
  return c;
}

describe("GET /v1/dashboard", () => {
  it("returns zeros, an empty attention list and the org's first activity for a new organization", async () => {
    const gp = await gpWithMfa(env.app);
    const d = await gp.c.ok("GET", "/v1/dashboard");
    expect(d.totals).toEqual({
      funds: 0,
      investors: 0,
      commitmentCents: "0",
      contributedCents: "0",
      unfundedCents: "0",
      distributedCents: "0",
    });
    expect(d.funds).toEqual([]);
    expect(d.attention).toEqual({
      checked: ["capital_calls", "distributions", "subscriptions", "k1", "documents"],
      items: [],
    });
    // Sign-in and MFA events are not fund activity; creating the org is.
    expect(d.activity.map((a: { summary: string }) => a.summary)).toEqual(["Created the organization"]);
    expect(d.activity[0].actorName).toBe(gp.slug);
  });

  it("is GP-only", async () => {
    const gp = await gpWithMfa(env.app);
    const { contact } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "L", lastName: "P", email: `${uniq("lp")}@example.test` },
      201,
    );
    const lp = await inviteLp(env.app, gp.c, contact.id, contact.email);
    expect((await lp.call("GET", "/v1/dashboard")).statusCode).toBe(403);
    expect((await client(env.app).call("GET", "/v1/dashboard")).statusCode).toBe(403);
  });

  it("totals positions, lists open calls, distributions and countersignatures, and applies dual control", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, positions } = await seedFund(env, gp.c, [
      { name: "a", amountCents: "60000000", fundedCents: "30000000", date: "2025-01-01" },
      { name: "b", amountCents: "40000000", fundedCents: "20000000", date: "2025-01-02" },
    ]);

    // An overdue call (due in the past) with one investor paid, and a draft call.
    const { capitalCall: overdue } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "fixed_amount", totalCents: "10000000", dueDate: "2020-01-01" },
      201,
    );
    await gp.c.ok("POST", `/v1/capital-calls/${overdue.id}/activate`, { quiet: true });
    await gp.c.ok("POST", `/v1/capital-calls/${overdue.id}/lines/${overdue.lines[0].id}/payments`, {
      amountCents: overdue.lines[0].amountCents,
      date: "2026-01-02",
      method: "wire",
    });
    const { capitalCall: draft } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "fixed_amount", totalCents: "1000000", dueDate: "2099-01-01" },
      201,
    );

    // A distribution confirmed by this admin: dual control means they can't authorize it.
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Pro rata", tiers: [{ id: "all", type: "pro_rata", classes: [cls.id] }] },
      201,
    );
    const { distribution } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/distributions`,
      { planId: plan.id, date: "2026-01-15", amountCents: "5000000" },
      201,
    );
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/confirm`);

    // A signed subscription waiting for countersignature.
    const { offering } = await gp.c.ok(
      "POST",
      "/v1/offerings",
      { fundId: fund.id, slug: uniq("o"), name: "Phase II", status: "private" },
      201,
    );
    const { subscriptionId } = await gp.c.ok(
      "POST",
      "/v1/subscriptions",
      {
        offeringId: offering.id,
        contactId: positions.a!.contactId,
        entityId: positions.a!.entityId,
        classId: cls.id,
        amountCents: "2500000",
      },
      201,
    );
    await forceSigned(gp.c, subscriptionId);

    const d = await gp.c.ok("GET", "/v1/dashboard");
    // Commitments 1,000,000; funded 500,000 at acceptance plus the 60,000 call payment.
    const paid = BigInt(overdue.lines[0].amountCents);
    expect(d.totals).toEqual({
      funds: 1,
      investors: 2,
      commitmentCents: "100000000",
      contributedCents: (50000000n + paid).toString(),
      unfundedCents: (50000000n - paid).toString(),
      distributedCents: "0",
    });
    expect(d.funds).toEqual([{ id: fund.id, name: "Fund", investors: 2, ...omitFunds(d.totals) }]);

    expect(kinds(d)).toEqual([
      "capital_call_overdue",
      "distribution_to_authorize",
      "subscriptions_to_countersign",
      "capital_call_draft",
    ]);
    const [late, auth, subs, drafted] = d.attention.items as Item[];
    expect(late).toMatchObject({
      objectId: overdue.id,
      fundId: fund.id,
      amountCents: (10000000n - paid).toString(),
      count: 1,
      href: `/app/capital-calls/${overdue.id}`,
      canAct: true,
    });
    expect(auth).toMatchObject({
      objectId: distribution.id,
      amountCents: "5000000",
      canAct: false,
      blockedReason: "dual_control",
      href: `/app/distributions/${distribution.id}`,
    });
    expect(subs).toMatchObject({ count: 1, amountCents: "2500000", href: `/app/offerings/${offering.id}` });
    expect(drafted).toMatchObject({ objectId: draft.id, amountCents: "1000000", canAct: true });

    // Another admin can authorize; a read-only teammate sees the work but can't act on any of it.
    const admin2 = await teammate(gp.c, "gp_admin");
    const d2 = await admin2.ok("GET", "/v1/dashboard");
    expect(d2.attention.items.find((i: Item) => i.kind === "distribution_to_authorize")).toMatchObject({
      canAct: true,
      blockedReason: null,
    });
    const ro = await teammate(gp.c, "gp_readonly");
    const d3 = await ro.ok("GET", "/v1/dashboard");
    expect(kinds(d3)).toEqual(kinds(d));
    expect(d3.attention.items.every((i: Item) => !i.canAct && i.blockedReason === "permission")).toBe(true);

    // Authorize and pay: distributed to date comes from the investor ledger.
    await admin2.ok("POST", `/v1/distributions/${distribution.id}/authorize`, {});
    expect(kinds(await gp.c.ok("GET", "/v1/dashboard"))).toContain("distribution_to_pay");
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/mark-paid`, { method: "wire" });
    const after = await gp.c.ok("GET", "/v1/dashboard");
    expect(after.totals.distributedCents).toBe("5000000");
    expect(kinds(after)).not.toContain("distribution_to_pay");

    // Activity reads as sentences, newest first, with the fund and a link.
    expect(after.activity).toHaveLength(10);
    expect(after.activity[0]).toMatchObject({
      summary: "Recorded payments for a distribution",
      fundId: fund.id,
      fundName: "Fund",
      href: `/app/distributions/${distribution.id}`,
    });
    expect(after.activity[1]).toMatchObject({ summary: "Authorized a distribution", actorName: "gp_admin" });
  });

  it("limits a fund-scoped teammate to their funds in every section", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund: mine } = await seedFund(env, gp.c, [
      { name: "a", amountCents: "1000000", fundedCents: "0", date: "2025-01-01" },
    ]);
    const { fund: other } = await seedFund(env, gp.c, [
      { name: "b", amountCents: "7000000", fundedCents: "0", date: "2025-01-01" },
      { name: "c", amountCents: "3000000", fundedCents: "0", date: "2025-01-01" },
    ]);
    for (const f of [mine, other])
      await gp.c.ok(
        "POST",
        `/v1/funds/${f.id}/capital-calls`,
        { mode: "pct_of_unfunded", pct: "0.5", dueDate: "2099-01-01" },
        201,
      );

    const all = await gp.c.ok("GET", "/v1/dashboard");
    expect(all.totals).toMatchObject({ funds: 2, investors: 3, commitmentCents: "11000000" });
    expect(all.attention.items.map((i: Item) => i.fundId).sort()).toEqual([mine.id, other.id].sort());

    const staff = await teammate(gp.c, "gp_staff", [mine.id]);
    const d = await staff.ok("GET", "/v1/dashboard");
    // The full audit log spans every fund, so a fund-scoped member can't read or verify it.
    for (const url of ["/v1/audit", "/v1/audit/verify"]) {
      const res = await staff.call("GET", url);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("audit_scoped");
    }
    expect(d.totals).toEqual({
      funds: 1,
      investors: 1,
      commitmentCents: "1000000",
      contributedCents: "0",
      unfundedCents: "1000000",
      distributedCents: "0",
    });
    expect(d.funds.map((f: { id: string }) => f.id)).toEqual([mine.id]);
    expect(d.attention.items.map((i: Item) => [i.kind, i.fundId])).toEqual([["capital_call_draft", mine.id]]);
    // gp_staff can create calls but not activate them.
    expect(d.attention.items[0]).toMatchObject({ canAct: false, blockedReason: "permission" });
    expect(d.activity.length).toBeGreaterThan(0);
    expect(d.activity.every((a: { fundId: string }) => a.fundId === mine.id)).toBe(true);
    expect(JSON.stringify(d)).not.toContain(other.id);
  });

  it("flags failed K-1 batches and documents that failed scanning", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await gp.c.ok("POST", "/v1/funds", { name: "Docs Fund" }, 201);
    const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    await owner`INSERT INTO k1_batches (organization_id, fund_id, tax_year, storage_key, status)
                VALUES (${gp.orgId}, ${fund.id}, 2025, 'x', 'failed')`;
    await owner`INSERT INTO documents (organization_id, scope, scope_id, fund_id, category, title, storage_key, sha256, scan_status)
                VALUES (${gp.orgId}, 'fund', ${fund.id}, ${fund.id}, 'report', 'Bad', 'k', '\\x00', 'infected')`;
    await owner.end();
    const d = await gp.c.ok("GET", "/v1/dashboard");
    expect(d.attention.items.map((i: Item) => [i.kind, i.count])).toEqual([
      ["k1_failed", null],
      ["documents_scan_failed", 1],
    ]);
  });
});

describe("describeAudit", () => {
  it("phrases common entries", () => {
    expect(describeAudit("create", "fund", {})).toBe("Created a fund");
    expect(describeAudit("state_change", "capital_call", { status: { from: "draft", to: "active" } })).toBe(
      "Activated a capital call",
    );
    expect(describeAudit("state_change", "k1_batch", { status: "review" })).toBe(
      "Finished matching a tax document batch",
    );
    expect(describeAudit("notify", "capital_call", {})).toBe("Sent reminders for a capital call");
    expect(describeAudit("create", "payment", {})).toBe("Recorded a payment");
    expect(describeAudit("frobnicate", "widget_thing", null)).toBe("Frobnicate widget thing");
  });
});

function omitFunds(t: Record<string, unknown>) {
  const { funds: _f, investors: _i, ...money } = t;
  return money;
}
