/**
 * E1.5 capital calls + manual funding, E1.6/E1.7 waterfall plans and distribution runs with dual
 * control and NACHA export, end to end through the API and Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateNachaFile } from "@os/nacha";
import { DevBankVault } from "../src/integrations/bankVault";
import { totp } from "../src/auth/totp";
import { type Client, type TestEnv, buildTestApp, client, gpWithMfa, uniq } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

/** Seed a fund with one class (100%) and positions through the real subscription flow. */
async function seedFund(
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
  const positions: Record<string, { entityId: string; positionId: string }> = {};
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
    positions[c.name] = { entityId: entity.id, positionId: acc.subscription.positionId };
  }
  return { fund, cls, positions };
}

/** Move an invited subscription to signed as the LP would, using owner SQL (test shortcut). */
async function forceSigned(_gp: Client, subscriptionId: string) {
  const owner = (await import("@os/db")).createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
  await owner`UPDATE subscriptions SET status = 'signed', signed_at = now(), accreditation_method = 'self_cert', document_sha256 = '\\x00'
              WHERE id = ${subscriptionId}`;
  await owner`UPDATE investing_entities SET accreditation_status = 'self_certified'
              WHERE id = (SELECT entity_id FROM commitments WHERE id = (SELECT commitment_id FROM subscriptions WHERE id = ${subscriptionId}))`;
  await owner.end();
}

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

    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/confirm`);
    // Plan is now used and immutable; a new plan save creates version 2.
    const v2 = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Standard", tiers },
      201,
    );
    expect(v2.plan.version).toBe(2);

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

    // Bank account on file, but still in its 24h cooling period: no ACH lines eligible.
    const acct = "000123456789";
    await gp.c.ok(
      "POST",
      `/v1/entities/${positions.solo!.entityId}/bank-accounts`,
      {
        provider: "dev",
        providerToken: DevBankVault.tokenFor(acct),
        last4: "6789",
        routingNumber: "021000021",
      },
      201,
    );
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
    await owner`UPDATE bank_account_refs SET usable_after = now() - interval '1 minute' WHERE entity_id = ${positions.solo!.entityId}`;

    const res = await gp.c.call("POST", `/v1/distributions/${distribution.id}/exports/nacha`, nachaBody);
    expect(res.statusCode, res.body).toBe(200);
    expect(validateNachaFile(res.body)).toEqual({ ok: true, errors: [] });
    expect(
      res.body
        .split("\n")
        .filter(Boolean)
        .every((l) => l.length === 94),
    ).toBe(true);
    expect(res.body).toContain("0000140000000"); // $1,400,000.00 LP total in the entry/controls
    // The raw account number is in the file but nowhere in the database.
    const [leak] =
      await owner`SELECT count(*)::int AS n FROM bank_account_refs WHERE provider_token LIKE ${"%" + acct + "%"} OR last4 = ${acct}`;
    expect(leak!.n).toBe(0);
    await owner.end();

    // Mark paid → ledger entries → completed.
    const paid = await gp.c.ok("POST", `/v1/distributions/${distribution.id}/mark-paid`, { method: "ach" });
    expect(paid.distribution.status).toBe("completed");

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
