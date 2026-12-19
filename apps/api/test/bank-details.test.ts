// SPDX-License-Identifier: AGPL-3.0-only
/**
 * DIST-03 bank details confirmed per distribution (QUESTIONS.md #39): the GP asks, the investor
 * confirms with a second factor, a new account waits 24 hours, the same account next time doesn't,
 * and the account number is erased once the payment is recorded.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@os/db";
import { validateNachaFile } from "@os/nacha";
import { totp } from "../src/auth/totp";
import { type TestEnv, buildTestApp, client, gpWithMfa, inviteLp, seedFund, uniq } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

const NACHA = {
  immediateDestination: "021000021",
  immediateDestinationName: "TEST BANK",
  immediateOrigin: "1123456789",
  immediateOriginName: "TEST SPONSOR",
  companyName: "TEST SPONSOR",
  companyIdentification: "1123456789",
  originatingDfiId: "02100002",
  effectiveEntryDate: "2026-01-05",
};
const BANK = { routingNumber: "021000021", accountNumber: "987654321", accountType: "checking" };

describe("bank details per distribution", () => {
  it("collects, holds, compares, exports and erases investor bank details", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, positions } = await seedFund(env, gp.c, [
      { name: "solo", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
    ]);
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Pro rata", tiers: [{ id: "all", type: "pro_rata", classes: [cls.id] }] },
      201,
    );
    const draft = async (date: string) => {
      const { distribution } = await gp.c.ok(
        "POST",
        `/v1/funds/${fund.id}/distributions`,
        { planId: plan.id, date, amountCents: "500000" },
        201,
      );
      return distribution as { id: string; lines: { id: string; participant: string }[] };
    };
    const d1 = await draft("2026-01-01");
    const entity = positions.solo!.entityId;
    const lpUrl = (d: { id: string }) => `/v1/lp/bank-details/${d.id}/${entity}`;
    const lp = await inviteLp(env.app, gp.c, positions.solo!.contactId, positions.solo!.email);

    // Nothing to request while the distribution is a draft, and nothing shown to the investor.
    expect((await gp.c.call("POST", `/v1/distributions/${d1.id}/bank-details/request`)).statusCode).toBe(409);
    await gp.c.ok("POST", `/v1/distributions/${d1.id}/confirm`);
    expect((await lp.ok("GET", "/v1/lp/bank-details")).items).toEqual([]);
    // A second factor is required before anything else.
    expect((await lp.call("PUT", lpUrl(d1), BANK)).json().error.code).toBe("mfa_enrollment_required");
    const { secret } = await lp.ok("POST", "/auth/totp/setup");
    await lp.ok("POST", "/auth/totp/enable", { code: totp(secret) });
    expect((await lp.call("PUT", lpUrl(d1), BANK)).statusCode).toBe(404);

    const req = await gp.c.ok("POST", `/v1/distributions/${d1.id}/bank-details/request`);
    expect(req).toEqual({ investors: 1, emails: 1 });
    // Asking again the same day doesn't email twice.
    expect(await gp.c.ok("POST", `/v1/distributions/${d1.id}/bank-details/request`)).toEqual({
      investors: 1,
      emails: 0,
    });
    const listed = await lp.ok("GET", "/v1/lp/bank-details");
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      distributionId: d1.id,
      entityId: entity,
      amountCents: "500000",
      bankDetails: { state: "needed" },
    });

    // A first account is accepted and held for 24 hours.
    const first = await lp.ok("PUT", lpUrl(d1), BANK);
    expect(new Date(first.usableAfter).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const after = (await lp.ok("GET", "/v1/lp/bank-details")).items[0].bankDetails;
    expect(after).toMatchObject({ state: "confirmed", accountLast4: "4321", matchesPrevious: null });

    // The owner is told, without account details.
    const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    const mail = await owner<{ template: string; data_json: Record<string, unknown> }[]>`
      SELECT template, data_json FROM email_outbox WHERE to_email = ${positions.solo!.email} AND template <> 'invitation' ORDER BY created_at`;
    expect(mail.map((m) => m.template)).toEqual([
      "distribution_bank_details_request",
      "distribution_bank_details_confirmed",
    ]);
    expect(JSON.stringify(mail)).not.toContain("4321");

    // Held: no export yet. Past the hold: exported, then erased when paid.
    await gp.c.ok("PUT", "/v1/settings/nacha", (({ effectiveEntryDate: _e, ...o }) => o)(NACHA));
    const authorize = async (id: string) => {
      await owner`UPDATE organizations SET dual_control_distributions = false WHERE id = ${gp.orgId}`;
      await gp.c.ok("POST", `/v1/distributions/${id}/authorize`, {});
    };
    await authorize(d1.id);
    const early = await gp.c.call("POST", `/v1/distributions/${d1.id}/exports/nacha`, NACHA);
    expect(early.statusCode).toBe(400);
    await owner`UPDATE distribution_bank_confirmations SET usable_after = now() WHERE distribution_id = ${d1.id}`;
    const file = await gp.c.call("POST", `/v1/distributions/${d1.id}/exports/nacha`, NACHA);
    expect(file.statusCode, file.body).toBe(200);
    expect(validateNachaFile(file.body).ok).toBe(true);
    expect(file.body).toContain("987654321");
    await gp.c.ok("POST", `/v1/distributions/${d1.id}/mark-paid`, { method: "ach" });
    const [erased] = await owner<{ account_enc: Buffer | null; erased_at: Date | null }[]>`
      SELECT account_enc, erased_at FROM distribution_bank_confirmations WHERE distribution_id = ${d1.id}`;
    expect(erased).toMatchObject({ account_enc: null });
    expect(erased!.erased_at).not.toBeNull();
    // Paid lines drop off the investor's list.
    expect((await lp.ok("GET", "/v1/lp/bank-details")).items).toEqual([]);

    // Next distribution: the same account is usable at once; a different one is held and flagged.
    const d2 = await draft("2026-04-01");
    await gp.c.ok("POST", `/v1/distributions/${d2.id}/confirm`);
    await gp.c.ok("POST", `/v1/distributions/${d2.id}/bank-details/request`);
    const same = await lp.ok("PUT", lpUrl(d2), BANK);
    expect(new Date(same.usableAfter).getTime()).toBeLessThanOrEqual(Date.now());
    const changed = await lp.ok("PUT", lpUrl(d2), { ...BANK, accountNumber: "11112222" });
    expect(new Date(changed.usableAfter).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const gpView = (await gp.c.ok("GET", `/v1/distributions/${d2.id}`)).distribution;
    expect(gpView.bankDetails[0]).toMatchObject({
      state: "confirmed",
      accountLast4: "2222",
      matchesPrevious: false,
      confirmedAs: "investor",
    });
    // Replacing details erases the earlier account number at once.
    const [live] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM distribution_bank_confirmations
      WHERE distribution_id = ${d2.id} AND account_enc IS NOT NULL`;
    expect(live!.n).toBe(1);

    // The sweep erases details for distributions that ended without recording the payment.
    await owner`UPDATE distributions SET status = 'cancelled' WHERE id = ${d2.id}`;
    const app = createPool(process.env.TEST_DATABASE_URL!, { max: 1 });
    const [swept] = await app<{ n: number }[]>`SELECT os_erase_stale_bank_details() AS n`;
    expect(swept!.n).toBeGreaterThanOrEqual(1);
    await app.end();
    const [rest] = await owner<{ left: number }[]>`
      SELECT count(*)::int AS left FROM distribution_bank_confirmations
      WHERE distribution_id = ${d2.id} AND account_enc IS NOT NULL`;
    expect(rest!.left).toBe(0);
    await owner.end();
  });

  it("keeps bank details away from other investors, delegates and other organizations", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, positions } = await seedFund(env, gp.c, [
      { name: "a", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
      { name: "b", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-02" },
    ]);
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "Pro rata", tiers: [{ id: "all", type: "pro_rata", classes: [cls.id] }] },
      201,
    );
    const { distribution } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/distributions`,
      { planId: plan.id, date: "2026-01-01", amountCents: "1000000" },
      201,
    );
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/confirm`);
    await gp.c.ok("POST", `/v1/distributions/${distribution.id}/bank-details/request`);
    const bUrl = `/v1/lp/bank-details/${distribution.id}/${positions.b!.entityId}`;

    const lpA = await inviteLp(env.app, gp.c, positions.a!.contactId, positions.a!.email);
    const { secret } = await lpA.ok("POST", "/auth/totp/setup");
    await lpA.ok("POST", "/auth/totp/enable", { code: totp(secret) });
    expect((await lpA.ok("GET", "/v1/lp/bank-details")).items).toHaveLength(1);
    expect((await lpA.call("PUT", bUrl, BANK)).statusCode).toBe(404);

    const other = await gpWithMfa(env.app);
    expect(
      (
        await other.c.call(
          "PUT",
          `/v1/distributions/${distribution.id}/entities/${positions.b!.entityId}/bank-details`,
          BANK,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await other.c.call("POST", `/v1/distributions/${distribution.id}/bank-details/request`)).statusCode,
    ).toBe(404);

    // A tax delegate can't see or enter bank details.
    const delegateEmail = `${uniq("cpa")}@example.test`;
    const { devToken } = await gp.c.ok(
      "POST",
      "/v1/invitations",
      { email: delegateEmail, role: "lp_delegate", contactId: positions.a!.contactId },
      201,
    );
    const cpa = client(env.app);
    await cpa.ok("POST", "/auth/invitations/accept", {
      token: devToken,
      password: "delegate password long",
      displayName: "CPA",
    });
    expect((await cpa.ok("GET", "/v1/lp/bank-details")).items).toEqual([]);
    expect((await cpa.call("PUT", bUrl, BANK)).statusCode).toBe(403);
  });
});
