// SPDX-License-Identifier: AGPL-3.0-only
/**
 * E1.3 + E1.4: deal room gating (506(b)/506(c)), soft commitments, subscription with e-sign,
 * countersign, funding and acceptance creating exactly one position.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@os/db";
import { totp } from "../src/auth/totp";
import { type TestEnv, buildTestApp, client, fundAndOffering, gpWithMfa, inviteLp, uniq } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

describe("deal room gating (RAISE-01)", () => {
  it("506(b): anonymous gets 404; LP sees it only after GP approval; GP can't publish it publicly", async () => {
    const gp = await gpWithMfa(env.app);
    const { offering } = await fundAndOffering(gp.c);
    const { contact } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Lee", lastName: "Partner", email: `${uniq("lee")}@example.test` },
      201,
    );
    const lp = await inviteLp(env.app, gp.c, contact.id, contact.email);

    const anon = client(env.app);
    expect((await anon.call("GET", `/public/${gp.slug}/offerings/${offering.slug}`)).statusCode).toBe(404);
    expect((await lp.ok("GET", "/v1/lp/offerings")).items).toEqual([]);
    expect((await lp.call("GET", `/v1/lp/offerings/${offering.slug}`)).statusCode).toBe(404);

    await gp.c.ok("POST", `/v1/offerings/${offering.id}/access`, { contactId: contact.id }, 201);
    const res = await lp.call("GET", `/v1/lp/offerings/${offering.slug}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-robots-tag"]).toContain("noindex");

    const bad = await gp.c.call("PATCH", `/v1/offerings/${offering.id}`, { status: "published" });
    expect(bad.statusCode).toBe(400);
  });

  it("506(c) published offerings are public; drafts and private ones are not", async () => {
    const gp = await gpWithMfa(env.app);
    const { offering } = await fundAndOffering(gp.c, { exemption: "506c", status: "published" });
    const anon = client(env.app);
    const pub = await anon.ok("GET", `/public/${gp.slug}/offerings/${offering.slug}`);
    expect(pub.offering.name).toBe("Main St");
    expect(pub.offering.fundingInstructions).toBeUndefined();
    await gp.c.ok("PATCH", `/v1/offerings/${offering.id}`, { status: "private" });
    expect((await anon.call("GET", `/public/${gp.slug}/offerings/${offering.slug}`)).statusCode).toBe(404);
  });

  it("changing wire instructions needs step-up and notifies every GP admin", async () => {
    const gp = await gpWithMfa(env.app);
    const { offering } = await fundAndOffering(gp.c);
    const res = await gp.c.ok("PUT", `/v1/offerings/${offering.id}/funding-instructions`, {
      wire: { bank: "Example Bank" },
    });
    expect(res.adminsNotified).toBe(1);
    await env.sql`UPDATE sessions SET step_up_at = now() - interval '10 minutes',
                  step_up_mfa_at = now() - interval '10 minutes' WHERE user_id = ${gp.userId}`;
    const change = () =>
      gp.c.call("PUT", `/v1/offerings/${offering.id}/funding-instructions`, { wire: { bank: "Other Bank" } });
    expect((await change()).json().error.code).toBe("step_up_mfa_required");
    // The password alone is not enough for wire instructions (money movement).
    await gp.c.ok("POST", "/auth/step-up", { password: gp.password });
    expect((await change()).json().error.code).toBe("step_up_mfa_required");
    // An authenticator code is. (Clear the replay guard: enrollment used the current time step.)
    await env.sql`UPDATE users SET totp_last_step = NULL WHERE id = ${gp.userId}`;
    await gp.c.ok("POST", "/auth/step-up", { code: totp(gp.secret) });
    expect((await change()).statusCode).toBe(200);
  });
});

describe("soft commitments → subscription → position", () => {
  it("runs the full flow and creates exactly one position", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, cls, offering } = await fundAndOffering(gp.c);
    const { contact } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Sam", lastName: "Saver", email: `${uniq("sam")}@example.test` },
      201,
    );
    const { entity } = await gp.c.ok(
      "POST",
      "/v1/entities",
      { type: "individual", legalName: "Sam Saver", contactId: contact.id, taxId: "222-33-4444" },
      201,
    );
    await gp.c.ok("POST", `/v1/offerings/${offering.id}/access`, { contactId: contact.id }, 201);
    const lp = await inviteLp(env.app, gp.c, contact.id, contact.email);

    // Soft commit: below the $50k minimum is a warning, not a block.
    const small = await lp.ok(
      "POST",
      `/v1/lp/offerings/${offering.id}/soft-commit`,
      { amountCents: "1000000" },
      201,
    );
    expect(small.warnings).toContain("below_minimum_investment");
    const soft = await lp.ok(
      "POST",
      `/v1/lp/offerings/${offering.id}/soft-commit`,
      { amountCents: "10000000" },
      201,
    );
    expect(soft.commitmentId).toBe(small.commitmentId); // one active soft commit per contact, updated

    let detail = await gp.c.ok("GET", `/v1/offerings/${offering.id}`);
    expect(detail.stats).toMatchObject({ softCommittedCents: "10000000", softCommitCount: 1 });

    // Convert to a subscription.
    const { subscriptionId } = await lp.ok(
      "POST",
      `/v1/lp/commitments/${soft.commitmentId}/subscribe`,
      { entityId: entity.id, classId: cls.id },
      201,
    );
    detail = await gp.c.ok("GET", `/v1/offerings/${offering.id}`);
    expect(detail.stats.softConversionRate).toBe("1.0000");

    await lp.ok("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, {
      answers: { residence: "TX" },
      accreditationMethod: "self_cert",
    });
    const submitted = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/submit`);
    expect(submitted.documentSha256).toMatch(/^[0-9a-f]{64}$/);

    // Signing requires the hash of exactly the reviewed document.
    const wrong = await lp.call("POST", `/v1/lp/subscriptions/${subscriptionId}/sign`, {
      consent: true,
      signerName: "Sam Saver",
      documentSha256: "0".repeat(64),
    });
    expect(wrong.statusCode).toBe(409);
    await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/sign`, {
      consent: true,
      signerName: "Sam Saver",
      documentSha256: submitted.documentSha256,
    });

    // LPs can't countersign or edit after signing.
    expect(
      (await lp.call("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, { answers: { residence: "CA" } }))
        .statusCode,
    ).toBe(409);
    expect(
      (await lp.call("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "countersigned" }))
        .statusCode,
    ).toBe(403);

    await gp.c.ok("POST", "/v1/subscriptions/countersign", { ids: [subscriptionId] });
    await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "funding_pending" });
    await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "funded" });
    const accepted = await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, {
      to: "accepted",
      effectiveDate: "2026-01-15",
    });
    expect(accepted.subscription.positionId).toBeTruthy();

    const cap = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    expect(cap.positions).toHaveLength(1);
    expect(cap.positions[0]).toMatchObject({
      units: "100000.00000000",
      contributedCents: "10000000",
      unfundedCents: "0",
      projectPctDisplay: "100.0000%",
    });
    expect(cap.reconciles).toBe(true);

    // Accepting again is not allowed (terminal state).
    expect(
      (await gp.c.call("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "accepted" }))
        .statusCode,
    ).toBe(409);

    // Signature evidence: LP + GP signatures with consent, IP and the document hash.
    const sigs = await withTenant(
      env.sql,
      { orgId: gp.orgId, userId: gp.userId },
      (tx) =>
        tx`SELECT signer_role, consent_text, document_sha256 FROM signatures WHERE subscription_id = ${subscriptionId} ORDER BY signed_at`,
    );
    expect(sigs.map((s) => s.signer_role)).toEqual(["lp", "gp"]);
    expect(Buffer.from(sigs[0]!.document_sha256 as Buffer).toString("hex")).toBe(submitted.documentSha256);
  });

  it("506(c) cannot be countersigned on self-certification; the $200k minimum-investment path works", async () => {
    const gp = await gpWithMfa(env.app);
    const { cls, offering } = await fundAndOffering(gp.c, { exemption: "506c", status: "published" });
    const { contact } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Cy", lastName: "C", email: `${uniq("cy")}@example.test` },
      201,
    );
    const { entity } = await gp.c.ok(
      "POST",
      "/v1/entities",
      { type: "individual", legalName: "Cy C", contactId: contact.id },
      201,
    );
    const lp = await inviteLp(env.app, gp.c, contact.id, contact.email);

    const sign = async (amountCents: string, method: string, reps?: object) => {
      const soft = await lp.ok("POST", `/v1/lp/offerings/${offering.id}/soft-commit`, { amountCents }, 201);
      const { subscriptionId } = await lp.ok(
        "POST",
        `/v1/lp/commitments/${soft.commitmentId}/subscribe`,
        { entityId: entity.id, classId: cls.id },
        201,
      );
      await lp.ok("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, {
        accreditationMethod: method,
        ...(reps ? { reps } : {}),
      });
      const { documentSha256 } = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/submit`);
      await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/sign`, {
        consent: true,
        signerName: "Cy C",
        documentSha256,
      });
      return subscriptionId as string;
    };

    const s1 = await sign("10000000", "self_cert");
    const blocked = await gp.c.call("POST", `/v1/subscriptions/${s1}/transition`, { to: "countersigned" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.message).toMatch(/506\(c\)/);

    const s2 = await sign("20000000", "min_investment", { accredited: true, notThirdPartyFinanced: true });
    await gp.c.ok("POST", `/v1/subscriptions/${s2}/transition`, { to: "countersigned" });
  });

  it("an LP cannot see or act on another LP's subscription", async () => {
    const gp = await gpWithMfa(env.app);
    const { cls, offering } = await fundAndOffering(gp.c);
    const mk = async (n: string) => {
      const { contact } = await gp.c.ok(
        "POST",
        "/v1/contacts",
        { firstName: n, lastName: "X", email: `${uniq(n)}@example.test` },
        201,
      );
      const { entity } = await gp.c.ok(
        "POST",
        "/v1/entities",
        { type: "individual", legalName: n, contactId: contact.id },
        201,
      );
      await gp.c.ok("POST", `/v1/offerings/${offering.id}/access`, { contactId: contact.id }, 201);
      return { contact, entity, lp: await inviteLp(env.app, gp.c, contact.id, contact.email) };
    };
    const a = await mk("ann");
    const b = await mk("bob");
    const soft = await a.lp.ok(
      "POST",
      `/v1/lp/offerings/${offering.id}/soft-commit`,
      { amountCents: "10000000" },
      201,
    );
    const { subscriptionId } = await a.lp.ok(
      "POST",
      `/v1/lp/commitments/${soft.commitmentId}/subscribe`,
      { entityId: a.entity.id, classId: cls.id },
      201,
    );

    expect((await b.lp.ok("GET", "/v1/lp/subscriptions")).items).toEqual([]);
    expect(
      (await b.lp.call("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, { answers: { x: "y" } }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await b.lp.call("POST", `/v1/lp/commitments/${soft.commitmentId}/subscribe`, {
          entityId: b.entity.id,
          classId: cls.id,
        })
      ).statusCode,
    ).toBe(404);
    // B can't subscribe through A's entity either.
    const bSoft = await b.lp.ok(
      "POST",
      `/v1/lp/offerings/${offering.id}/soft-commit`,
      { amountCents: "10000000" },
      201,
    );
    expect(
      (
        await b.lp.call("POST", `/v1/lp/commitments/${bSoft.commitmentId}/subscribe`, {
          entityId: a.entity.id,
          classId: cls.id,
        })
      ).statusCode,
    ).toBe(404);
    // And LPs can't reach GP endpoints.
    expect((await b.lp.call("GET", "/v1/contacts")).statusCode).toBe(403);
  });
});
