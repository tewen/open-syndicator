// SPDX-License-Identifier: AGPL-3.0-only
/** Returned ACH payments in both directions, and the investor's view of a capital call. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, type Sql } from "@os/db";
import { type TestEnv, buildTestApp, fundAndOffering, gpWithMfa, inviteLp, seedFund, uniq } from "./helpers";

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

const WIRE = { bankName: "First Test Bank", routingNumber: "021000021", accountNumber: "5550001111" };
const RETURN = { returnCode: "R03", returnedOn: "2026-01-08" };
const returnMail = (email: string) => owner`
  SELECT id FROM email_outbox WHERE to_email = ${email} AND template = 'ach_payment_returned'`;

describe("capital calls for investors", () => {
  it("shows the amount due and that offering's instructions, and reopens when an ACH payment is returned", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "ann", amountCents: "10000000", fundedCents: "0", date: "2025-01-01" },
      { name: "bob", amountCents: "10000000", fundedCents: "0", date: "2025-01-01" },
    ]);
    const lp = await inviteLp(env.app, gp.c, positions.ann!.contactId, positions.ann!.email);
    const { capitalCall } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "pct_of_unfunded", pct: "0.5", dueDate: "2026-02-01" },
      201,
    );
    const list = async () => (await lp.ok("GET", "/v1/lp/capital-calls")).items;
    expect(await list()).toEqual([]); // drafts are the sponsor's business
    await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/activate`, {});
    expect(await list()).toMatchObject([{ outstandingCents: "5000000", paymentInstructions: null }]);

    const { items: offerings } = await gp.c.ok("GET", "/v1/offerings");
    await gp.c.ok("PUT", `/v1/offerings/${offerings[0].id}/funding-instructions`, { wire: WIRE });
    // Another offering in the same fund, with other instructions, must not leak into this call.
    const { offering: other } = await gp.c.ok(
      "POST",
      "/v1/offerings",
      { fundId: fund.id, slug: uniq("other"), name: "Other" },
      201,
    );
    await gp.c.ok("PUT", `/v1/offerings/${other.id}/funding-instructions`, { wire: { bankName: "Wrong" } });
    expect(await list()).toEqual([
      {
        id: expect.any(String),
        fundName: "Fund",
        entityName: "ann LP",
        dueDate: "2026-02-01",
        amountCents: "5000000",
        paidCents: "0",
        outstandingCents: "5000000",
        paymentInstructions: { wire: WIRE, check: null, achEnabled: false },
      },
    ]);

    // Two ACH payments; the second is returned after the call was closed.
    const line = capitalCall.lines.find(
      (l: { positionId: string }) => l.positionId === positions.ann!.positionId,
    );
    const pay = async (amountCents: string, method: string) =>
      (
        await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/lines/${line.id}/payments`, {
          amountCents,
          date: "2026-01-05",
          method,
        })
      ).capitalCall.payments;
    await pay("2000000", "wire");
    const [wire, ach] = await pay("3000000", "ach");
    expect(await list()).toMatchObject([{ outstandingCents: "0", paymentInstructions: null }]);
    await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/close`);

    const ret = (id: string, body: object = RETURN) =>
      gp.c.call("POST", `/v1/capital-calls/${capitalCall.id}/payments/${id}/return`, body);
    expect((await ret(wire.id)).statusCode).toBe(404);
    expect((await ret(ach.id, { returnedOn: "2026-01-08" })).statusCode).toBe(400);
    const res = await ret(ach.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().capitalCall).toMatchObject({ status: "active", paidCents: "2000000" });
    expect(res.json().capitalCall.payments[1]).toMatchObject({
      status: "error",
      returnCode: "R03",
      returnedOn: "2026-01-08",
    });
    expect((await ret(ach.id)).statusCode).toBe(409);
    expect(await list()).toMatchObject([{ outstandingCents: "3000000" }]);
    expect(await returnMail(gp.email)).toHaveLength(1);

    const cap = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    const ann = cap.positions.find((x: { id: string }) => x.id === positions.ann!.positionId);
    expect(ann).toMatchObject({ contributedCents: "2000000", unfundedCents: "8000000" });
    const tx = await lp.ok("GET", "/v1/lp/transactions");
    expect(
      tx.items.map((t: { amountCents: string; returned: boolean }) => [t.amountCents, t.returned]),
    ).toEqual(
      expect.arrayContaining([
        ["2000000", false],
        ["3000000", false],
        ["-3000000", true],
      ]),
    );
    const csv = await lp.call("GET", "/v1/lp/transactions?format=csv");
    expect(csv.body).toContain("contribution_returned,Fund,ann LP,-30000.00,ach");
    const report = await gp.c.call("POST", "/v1/reports", { kind: "contributions", format: "csv" });
    expect(report.body).toContain(",-30000.00,ach,ACH payment returned: R03");
  });

  it("falls back to a fund's instructions for imported positions only when they're unambiguous", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "imp", amountCents: "1000000", fundedCents: "0", date: "2025-01-01" },
    ]);
    await owner`UPDATE positions SET subscription_id = NULL WHERE id = ${positions.imp!.positionId}`;
    const lp = await inviteLp(env.app, gp.c, positions.imp!.contactId, positions.imp!.email);
    const { capitalCall } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "pct_of_unfunded", pct: "1", dueDate: "2026-02-01" },
      201,
    );
    await gp.c.ok("POST", `/v1/capital-calls/${capitalCall.id}/activate`, {});
    const instructions = async () =>
      (await lp.ok("GET", "/v1/lp/capital-calls")).items[0].paymentInstructions;
    const { items } = await gp.c.ok("GET", "/v1/offerings");
    await gp.c.ok("PUT", `/v1/offerings/${items[0].id}/funding-instructions`, { wire: WIRE });
    expect(await instructions()).toMatchObject({ wire: WIRE });
    // Another fund's offering doesn't matter; a second one in this fund makes it ambiguous.
    const elsewhere = await fundAndOffering(gp.c);
    await gp.c.ok("PUT", `/v1/offerings/${elsewhere.offering.id}/funding-instructions`, { wire: WIRE });
    expect(await instructions()).toMatchObject({ wire: WIRE });
    const { offering } = await gp.c.ok(
      "POST",
      "/v1/offerings",
      { fundId: fund.id, slug: uniq("two"), name: "Two" },
      201,
    );
    await gp.c.ok("PUT", `/v1/offerings/${offering.id}/funding-instructions`, { wire: { bankName: "B" } });
    expect(await instructions()).toBeNull();
  });
});

describe("returned distribution payments", () => {
  it("reverses the ledger, asks for bank details again, and lets the investor be repaid", async () => {
    const gp = await gpWithMfa(env.app);
    await owner`UPDATE organizations SET dual_control_distributions = false WHERE id = ${gp.orgId}`;
    const { fund, cls, positions } = await seedFund(env, gp.c, [
      { name: "ann", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
      { name: "bob", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
    ]);
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      {
        name: "ROC then split",
        tiers: [
          { id: "roc", type: "return_of_capital", classes: [cls.id] },
          { id: "split", type: "split", classes: [cls.id], gpShare: "0.20" },
        ],
      },
      201,
    );
    const draft = async (amountCents: string, date = "2026-01-01") =>
      (
        await gp.c.ok(
          "POST",
          `/v1/funds/${fund.id}/distributions`,
          { planId: plan.id, date, amountCents },
          201,
        )
      ).distribution;
    const d = await draft("20500000");
    const url = `/v1/distributions/${d.id}`;
    const ann = positions.ann!.entityId;
    await gp.c.ok("POST", `${url}/confirm`);
    await gp.c.ok("PUT", `${url}/entities/${ann}/bank-details`, {
      routingNumber: "021000021",
      accountNumber: "987654321",
      accountType: "checking",
    });
    await gp.c.ok("POST", `${url}/authorize`, {});
    const ret = (entity: string) =>
      gp.c.call("POST", `${url}/entities/${entity}/payment-return`, { ...RETURN, reason: "No account" });
    expect((await ret(ann)).statusCode).toBe(409); // nothing paid yet
    const paid = await gp.c.ok("POST", `${url}/mark-paid`, { method: "ach" });
    expect(paid.distribution.status).toBe("completed");

    const lp = await inviteLp(env.app, gp.c, positions.ann!.contactId, positions.ann!.email);
    const received = async () => (await lp.ok("GET", "/v1/lp/dashboard")).totals.distributedCents;
    expect(await received()).toBe("10200000");

    const res = await ret(ann);
    expect(res.statusCode, res.body).toBe(200);
    const after = res.json().distribution;
    expect(after.status).toBe("partially_failed");
    const annLines = after.lines.filter((l: { entityId: string }) => l.entityId === ann);
    expect(annLines).toHaveLength(2);
    for (const l of annLines)
      expect(l).toMatchObject({ paymentStatus: "error", returnCode: "R03", failureReason: "No account" });
    const bobLines = after.lines.filter((l: { entityId: string }) => l.entityId === positions.bob!.entityId);
    for (const l of bobLines) expect(l.paymentStatus).toBe("success");
    const bank = after.bankDetails.find((b: { entityId: string }) => b.entityId === ann);
    expect(bank).toMatchObject({ state: "needed", unpaidCents: "10200000" });
    expect((await ret(ann)).statusCode).toBe(409);
    expect(await returnMail(gp.email)).toHaveLength(1);
    expect(await received()).toBe("0");
    const item = (await gp.c.ok("GET", "/v1/dashboard")).attention.items.find(
      (i: { objectId: string }) => i.objectId === d.id,
    );
    expect(item).toMatchObject({ kind: "distribution_payments_failed", count: 2 });

    // The waterfall sees Ann's capital as still outstanding: the next dollars go to her.
    const next = await draft("5000000");
    expect(next.byTier).toEqual({ roc: { lpCents: "5000000", gpCents: "0" } });
    expect(next.lines.map((l: { entityId: string }) => l.entityId)).toContain(ann);

    // Paid again by check: complete, and counted once.
    const again = await gp.c.ok("POST", `${url}/mark-paid`, { method: "check" });
    expect(again.distribution.status).toBe("completed");
    expect(
      again.distribution.lines
        .filter((l: { entityId: string }) => l.entityId === ann)
        .every((l: { paymentStatus: string }) => l.paymentStatus === "success"),
    ).toBe(true);
    expect(await received()).toBe("10200000");
    expect((await ret(ann)).statusCode).toBe(409); // a check isn't an ACH payment
    expect((await gp.c.ok("GET", "/v1/audit/verify")).ok ?? true).toBe(true);
  });
});
