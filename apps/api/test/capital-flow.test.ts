// SPDX-License-Identifier: AGPL-3.0-only
/**
 * E1.5 capital calls + manual funding, E1.6/E1.7 waterfall plans and distribution runs with dual
 * control and NACHA export, end to end through the API and Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateNachaFile } from "@os/nacha";
import { totp } from "../src/auth/totp";
import { type TestEnv, buildTestApp, client, gpWithMfa, seedFund as seed, uniq } from "./helpers";

const seedFund = (gp: Parameters<typeof seed>[1], c: Parameters<typeof seed>[2]) => seed(env, gp, c);

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

describe("capital calls (CAP-02, test C1 through the API)", () => {
  it("allocates 25% of unfunded, locks on activation, records funding, and blocks delete once funded", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(gp.c, [
      { name: "a", amountCents: "50000000", fundedCents: "0", date: "2025-01-01" },
      { name: "b", amountCents: "30000000", fundedCents: "0", date: "2025-01-02" },
      { name: "c", amountCents: "20000000", fundedCents: "0", date: "2025-01-03" },
    ]);
    const { capitalCall } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "pct_of_unfunded", pct: "0.25", dueDate: "2026-02-01" },
      201,
    );
    expect(capitalCall.lines.map((l: { amountCents: string }) => l.amountCents)).toEqual([
      "12500000",
      "7500000",
      "5000000",
    ]);
    expect(capitalCall.totalCents).toBe("25000000");

    await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/activate`, { quiet: false });
    const line = capitalCall.lines[0];
    expect(
      (
        await gp.c.call("PATCH", `/v1/capital-calls/${capitalCall.id}/lines/${line.id}`, {
          amountCents: "1",
          reason: "x",
        })
      ).statusCode,
    ).toBe(409);

    await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/lines/${line.id}/payments`, {
      amountCents: "12500000",
      date: "2026-01-20",
      method: "wire",
    });
    expect(
      (
        await gp.c.call("POST", `/v1/capital-calls/${capitalCall.id}/lines/${line.id}/payments`, {
          amountCents: "1",
          date: "2026-01-20",
          method: "wire",
        })
      ).statusCode,
    ).toBe(400);

    const cap = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    const a = cap.positions.find((x: { id: string }) => x.id === positions.a!.positionId);
    expect(a).toMatchObject({ contributedCents: "12500000", unfundedCents: "37500000" });

    // Reminders go only to unpaid lines: b and c.
    const rem = await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/remind`);
    expect(rem.remindersQueued).toBe(2);

    expect((await gp.c.call("DELETE", `/v1/capital-calls/${capitalCall.id}`)).statusCode).toBe(409);
  });

  it("fixed-amount calls split pro rata by commitment (C2) and sum exactly", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await seedFund(gp.c, [
      { name: "a", amountCents: "33333300", fundedCents: "0", date: "2025-01-01" },
      { name: "b", amountCents: "33333300", fundedCents: "0", date: "2025-01-02" },
      { name: "c", amountCents: "33333400", fundedCents: "0", date: "2025-01-03" },
    ]);
    const { capitalCall } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "fixed_amount", totalCents: "10000000", dueDate: "2026-02-01" },
      201,
    );
    expect(capitalCall.lines.map((l: { amountCents: string }) => l.amountCents)).toEqual([
      "3333330",
      "3333330",
      "3333340",
    ]);
    // Draft calls can be deleted.
    await gp.c.ok("DELETE", `/v1/capital-calls/${capitalCall.id}`);
  });
});

describe("distribution run (DIST-02/03, test W3 through the API)", () => {
  it("drafts with the W3 plan, enforces dual control and step-up, exports a valid NACHA file, and writes ledgers", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, positions } = await seedFund(gp.c, [
      { name: "solo", amountCents: "100000000", fundedCents: "100000000", date: "2025-01-01" },
    ]);
    const tiers = [
      { id: "roc", type: "return_of_capital", classes: [cls.id] },
      { id: "pref", type: "preferred_return", classes: [cls.id], rate: "0.08" },
      { id: "catchup", type: "catch_up", classes: [cls.id], targetGpShare: "0.20" },
      { id: "split", type: "split", classes: [cls.id], gpShare: "0.20" },
    ];
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Standard", tiers },
      201,
    );
    const { distribution } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/distributions`,
      { planId: plan.id, date: "2026-01-01", amountCents: "150000000" },
      201,
    );
    expect(distribution.byTier).toEqual({
      roc: { lpCents: "100000000", gpCents: "0" },
      pref: { lpCents: "8000000", gpCents: "0" },
      catchup: { lpCents: "0", gpCents: "2000000" },
      split: { lpCents: "32000000", gpCents: "8000000" },
    });
    expect(distribution.linesTotalCents).toBe("150000000");

    const listed = await gp.c.ok("GET", `/v1/funds/${fund.id}/distributions`);
    expect(listed.items.map((d: { id: string; status: string }) => [d.id, d.status])).toEqual([
      [distribution.id, "draft"],
    ]);
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/confirm`);
    // Plan is now used and immutable; a new plan save creates version 2.
    const v2 = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Standard", tiers },
      201,
    );
    expect(v2.plan.version).toBe(2);

    // Tiers saved without an allocation mode get the default: individual for ROC and pref, else pro rata.
    const plans = await gp.c.ok("GET", `/v1/funds/${fund.id}/waterfall-plans`);
    const saved = plans.items.find((pl: { id: string }) => pl.id === v2.plan.id);
    expect(saved.tiers.map((t: { id: string; allocationMode: string }) => [t.id, t.allocationMode])).toEqual([
      ["roc", "individual"],
      ["pref", "individual"],
      ["catchup", "pro_rata"],
      ["split", "pro_rata"],
    ]);

    // Dual control: the confirming admin can't authorize.
    const self = await gp.c.call("POST", `/v1/distributions/${distribution.id}/authorize`, {});
    expect(self.json().error.code).toBe("dual_control_required");

    // Invite a second admin.
    const email = `${uniq("admin2")}@example.test`;
    const { devToken } = await gp.c.ok("POST", "/v1/invitations", { email, role: "gp_admin" }, 201);
    const admin2 = client(env.app);
    await admin2.ok("POST", "/auth/invitations/accept", {
      token: devToken,
      password: "second admin password",
      displayName: "Admin 2",
    });
    expect(
      (await admin2.call("POST", `/v1/distributions/${distribution.id}/authorize`, {})).json().error.code,
    ).toBe("mfa_enrollment_required");
    const { secret } = await admin2.ok("POST", "/auth/totp/setup");
    await admin2.ok("POST", "/auth/totp/enable", { code: totp(secret) });
    await admin2.ok("POST", `/v1/distributions/${distribution.id}/authorize`, {});

    // Bank details for this distribution, entered by the sponsor on the investor's behalf. A first
    // account waits out the 24h hold, so no ACH lines are eligible yet.
    const acct = "000123456789";
    const soloBank = `/v1/distributions/${distribution.id}/entities/${positions.solo!.entityId}/bank-details`;
    const badRouting = await gp.c.call("PUT", soloBank, {
      routingNumber: "021000022",
      accountNumber: acct,
      accountType: "checking",
    });
    expect(badRouting.statusCode).toBe(400);
    await gp.c.ok("PUT", soloBank, {
      routingNumber: "021000021",
      accountNumber: acct,
      accountType: "checking",
    });
    const held = (await gp.c.ok("GET", `/v1/distributions/${distribution.id}`)).distribution;
    expect(held.bankDetails).toHaveLength(1);
    expect(held.bankDetails[0]).toMatchObject({
      entityId: positions.solo!.entityId,
      unpaidCents: "140000000",
      state: "confirmed",
      accountLast4: "6789",
      routingNumber: "021000021",
      matchesPrevious: null,
      confirmedAs: "sponsor",
    });
    const nachaBody = {
      immediateDestination: "021000021",
      immediateDestinationName: "TEST BANK",
      immediateOrigin: "1123456789",
      immediateOriginName: "TEST SPONSOR",
      companyName: "TEST SPONSOR",
      companyIdentification: "1123456789",
      originatingDfiId: "02100002",
      effectiveEntryDate: "2026-01-05",
    };
    expect(
      (await gp.c.call("POST", `/v1/distributions/${distribution.id}/exports/nacha`, nachaBody)).statusCode,
    ).toBe(400);
    const owner = (await import("@os/db")).createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    await owner`UPDATE distribution_bank_confirmations SET usable_after = now() - interval '1 minute' WHERE entity_id = ${positions.solo!.entityId}`;

    const res = await gp.c.call("POST", `/v1/distributions/${distribution.id}/exports/nacha`, nachaBody);
    expect(res.statusCode, res.body).toBe(200);
    expect(validateNachaFile(res.body)).toEqual({ ok: true, errors: [] });

    // Saved per organization: later exports need only the effective date.
    const dateOnly = { effectiveEntryDate: "2026-01-05" };
    const unsaved = await gp.c.call("POST", `/v1/distributions/${distribution.id}/exports/nacha`, dateOnly);
    expect(unsaved.json().error.code).toBe("nacha_settings_missing");
    expect((await gp.c.ok("GET", "/v1/settings/nacha")).settings).toBeNull();
    const { effectiveEntryDate: _date, ...originator } = nachaBody;
    await gp.c.ok("PUT", "/v1/settings/nacha", originator);
    expect((await gp.c.ok("GET", "/v1/settings/nacha")).settings).toMatchObject(originator);
    const fromSettings = await gp.c.call(
      "POST",
      `/v1/distributions/${distribution.id}/exports/nacha`,
      dateOnly,
    );
    expect(fromSettings.statusCode, fromSettings.body).toBe(200);
    expect(fromSettings.body.split("\n")[0]).toContain("TEST BANK");
    expect(validateNachaFile(fromSettings.body)).toEqual({ ok: true, errors: [] });
    expect(
      res.body
        .split("\n")
        .filter(Boolean)
        .every((l) => l.length === 94),
    ).toBe(true);
    expect(res.body).toContain("0000140000000"); // $1,400,000.00 LP total in the entry/controls
    // The raw account number is in the file but stored only encrypted, and only until it's paid.
    const [leak] = await owner`
      SELECT count(*)::int AS n FROM distribution_bank_confirmations
      WHERE position(${acct}::bytea IN account_enc) > 0 OR account_last4 = ${acct}`;
    expect(leak!.n).toBe(0);

    // Mark paid → ledger entries → completed, and the account number is erased.
    const paid = await gp.c.ok("POST", `/v1/distributions/${distribution.id}/mark-paid`, { method: "ach" });
    expect(paid.distribution.status).toBe("completed");
    expect(paid.distribution.bankDetails[0].state).toBe("erased");
    const [kept] = await owner`
      SELECT count(*)::int AS n FROM distribution_bank_confirmations WHERE entity_id = ${positions.solo!.entityId} AND account_enc IS NOT NULL`;
    expect(kept!.n).toBe(0);
    await owner.end();

    // A second distribution sees capital returned and pref paid: only profit split remains.
    const { distribution: d2 } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/distributions`,
      { planId: v2.plan.id, date: "2026-01-01", amountCents: "1000000" },
      201,
    );
    expect(d2.byTier).toEqual({ split: { lpCents: "800000", gpCents: "200000" } });

    const reg = await gp.c.call("POST", `/v1/distributions/${distribution.id}/exports/register`);
    expect(reg.statusCode).toBe(200);
    expect(reg.body).toContain("ach");
  });

  it("rejects plans that leave cash unallocated and tiers that reference other funds' classes", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls } = await seedFund(gp.c, [
      { name: "x", amountCents: "1000000", fundedCents: "1000000", date: "2025-01-01" },
    ]);
    const bad = await gp.c.call("POST", `/v1/funds/${fund.id}/waterfall-plans`, {
      name: "Bad",
      tiers: [{ id: "roc", type: "return_of_capital", classes: ["00000000-0000-7000-8000-000000000000"] }],
    });
    expect(bad.statusCode).toBe(400);
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "ROC only", tiers: [{ id: "roc", type: "return_of_capital", classes: [cls.id] }] },
      201,
    );
    const over = await gp.c.call("POST", `/v1/funds/${fund.id}/distributions`, {
      planId: plan.id,
      date: "2026-01-01",
      amountCents: "2000000",
    });
    expect(over.statusCode).toBe(400);
    expect(over.json().error.message).toMatch(/unallocated/);
  });
});
