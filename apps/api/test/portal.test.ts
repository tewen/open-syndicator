// SPDX-License-Identifier: AGPL-3.0-only
/** PORT-01: the LP dashboard reflects ledger activity with §5.4 metrics; LPs only see their own data. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestEnv, buildTestApp, gpWithMfa, inviteLp, seedFund } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

describe("LP dashboard", () => {
  it("shows contributions, distributions, EM and transactions after a W3 distribution", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, positions } = await seedFund(env, gp.c, [
      { name: "alice", amountCents: "60000000", fundedCents: "60000000", date: "2025-01-01" },
      { name: "bob", amountCents: "40000000", fundedCents: "40000000", date: "2025-01-01" },
    ]);
    const tiers = [
      { id: "roc", type: "return_of_capital", classes: [cls.id] },
      { id: "pref", type: "preferred_return", classes: [cls.id], rate: "0.08" },
      { id: "irr15", type: "irr_hurdle", classes: [cls.id], rate: "0.15", gpShare: "0.20" },
      { id: "after", type: "split", classes: [cls.id], gpShare: "0.30" },
    ];
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "IRR", tiers },
      201,
    );
    const { distribution } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/distributions`,
      { planId: plan.id, date: "2026-01-01", amountCents: "150000000" },
      201,
    );
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/confirm`);
    // Single-admin org for this test: turn dual control off.
    const { createPool } = await import("@os/db");
    const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    await owner`UPDATE organizations SET dual_control_distributions = false WHERE id = ${gp.orgId}`;
    await owner`INSERT INTO fund_navs (organization_id, fund_id, as_of, nav_cents) VALUES (${gp.orgId}, ${fund.id}, '2026-01-02', 0)`;
    await owner.end();
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/authorize`, {});
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/mark-paid`, { method: "wire" });

    const alice = await inviteLp(env.app, gp.c, positions.alice!.contactId, positions.alice!.email);
    const dash = await alice.ok("GET", "/v1/lp/dashboard");
    // W5: Alice receives $829,650.00 of the $1,382,750 LP total.
    expect(dash.totals).toMatchObject({
      contributedCents: "60000000",
      distributedCents: "82965000",
      equityMultiple: "1.3828",
      dpi: "1.3828",
    });
    expect(dash.holdings).toHaveLength(1);
    expect(dash.holdings[0].projectPct).toBe("0.60000000");
    expect(Number(dash.totals.irr)).toBeGreaterThan(0.38);

    const tx = await alice.ok("GET", "/v1/lp/transactions");
    expect([...new Set(tx.items.map((t: { type: string }) => t.type))].sort()).toEqual([
      "contribution",
      "pref_paid",
      "profit",
      "return_of_capital",
    ]);
    const csv = await alice.call("GET", "/v1/lp/transactions?format=csv");
    expect(csv.body.split("\r\n")[0]).toBe("date,type,fund,investing_entity,amount,method");
    expect(csv.body).toContain("600000.00");

    // Bob's LP login sees only Bob.
    const bob = await inviteLp(env.app, gp.c, positions.bob!.contactId, positions.bob!.email);
    const bobDash = await bob.ok("GET", "/v1/lp/dashboard");
    expect(bobDash.totals.distributedCents).toBe("55310000");
    expect(bobDash.holdings.map((h: { entityName: string }) => h.entityName)).toEqual(["bob LP"]);
  });
});
