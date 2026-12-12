// SPDX-License-Identifier: AGPL-3.0-only
/** COMM-01: audience, send/schedule/cancel, CC/BCC once, tracking, marketing-only unsubscribe, LP view. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@os/db";
import { type TestEnv, buildTestApp, gpWithMfa, inviteLp, seedFund } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

const outbox = (orgId: string) =>
  withTenant(
    env.sql,
    { orgId, userId: null },
    (tx) =>
      tx<
        {
          to_email: string;
          cc: string[];
          bcc: string[];
          is_marketing: boolean;
          data_json: { trackingToken: string };
          send_after: Date;
        }[]
      >`
      SELECT to_email, cc, bcc, is_marketing, data_json, send_after FROM email_outbox WHERE template = 'investor_update' ORDER BY to_email`,
  );

describe("investor updates", () => {
  it("sends to the fund's investors with tracking; LPs read it in the portal", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "alice", amountCents: "1000000", fundedCents: "1000000", date: "2025-01-01" },
      { name: "bob", amountCents: "1000000", fundedCents: "1000000", date: "2025-01-01" },
    ]);
    // A lead outside the fund must not receive it.
    await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Lee", lastName: "Lead", email: "lead@example.test" },
      201,
    );

    const { communication } = await gp.c.ok(
      "POST",
      "/v1/communications",
      {
        subject: "Q4 update",
        bodyMarkdown: "## Occupancy\nUp to **96%**.",
        audience: { funds: [fund.id] },
        cc: ["ir@example.test"],
        bcc: ["archive@example.test"],
      },
      201,
    );
    expect((await gp.c.ok("POST", `/v1/communications/${communication.id}/audience-preview`)).count).toBe(2);
    expect(
      (await gp.c.call("POST", "/v1/communications", { subject: "x", bodyMarkdown: "y", audience: {} }))
        .statusCode,
    ).toBe(400);

    const sent = await gp.c.ok("POST", `/v1/communications/${communication.id}/send`, {});
    expect(sent.recipients).toBe(2);
    const mails = await outbox(gp.orgId);
    expect(mails.map((m) => m.to_email).sort()).toEqual(
      [positions.alice!.email, positions.bob!.email].sort(),
    );
    // CC/BCC copied exactly once.
    expect(mails.flatMap((m) => m.cc)).toEqual(["ir@example.test"]);
    expect(mails.flatMap((m) => m.bcc)).toEqual(["archive@example.test"]);
    expect((await gp.c.call("POST", `/v1/communications/${communication.id}/send`, {})).statusCode).toBe(409);

    // Click tracking redirects into the portal only, and counts.
    const token = mails[0]!.data_json.trackingToken;
    const click = await env.app.inject({ method: "GET", url: `/t/c/${token}` });
    expect(click.statusCode).toBe(302);
    expect(click.headers.location).toBe(`http://localhost:3000/portal/updates/${communication.id}`);
    const pixel = await env.app.inject({ method: "GET", url: `/t/o/${token}` });
    expect(pixel.headers["content-type"]).toBe("image/gif");
    const unknown = await env.app.inject({ method: "GET", url: `/t/c/00000000-0000-7000-8000-000000000000` });
    expect(unknown.headers.location).toBe("http://localhost:3000/portal");

    const detail = await gp.c.ok("GET", `/v1/communications/${communication.id}`);
    expect(detail.recipients.filter((r: { click_count: number }) => r.click_count === 1)).toHaveLength(1);
    const list = await gp.c.ok("GET", "/v1/communications");
    expect(list.items[0].stats).toEqual({ recipients: 2, opened: 1, clicked: 1 });

    const alice = await inviteLp(env.app, gp.c, positions.alice!.contactId, positions.alice!.email);
    const updates = await alice.ok("GET", "/v1/lp/updates");
    expect(updates.items.map((u: { subject: string }) => u.subject)).toEqual(["Q4 update"]);
    const read = await alice.ok("GET", `/v1/lp/updates/${communication.id}`);
    expect(read.bodyMarkdown).toContain("96%");
  });

  it("schedules and cancels; marketing respects unsubscribe, which never affects transactional notices", async () => {
    const gp = await gpWithMfa(env.app);
    await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Pat", lastName: "P", email: "pat-mkt@example.test", tags: ["newsletter"] },
      201,
    );
    await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Sam", lastName: "S", email: "sam-mkt@example.test", tags: ["newsletter"] },
      201,
    );

    const later = new Date(Date.now() + 86400_000).toISOString();
    const { communication: m1 } = await gp.c.ok(
      "POST",
      "/v1/communications",
      { subject: "New deal", bodyMarkdown: "Soon", audience: { tags: ["newsletter"] }, isMarketing: true },
      201,
    );
    const s1 = await gp.c.ok("POST", `/v1/communications/${m1.id}/send`, { scheduledFor: later });
    expect(s1.recipients).toBe(2);
    const scheduled = await outbox(gp.orgId);
    expect(scheduled.every((m) => m.send_after.getTime() > Date.now() + 3600_000 && m.is_marketing)).toBe(
      true,
    );

    // Unsubscribe via GET confirmation page, then one-click POST.
    const token = scheduled.find((m) => m.to_email === "pat-mkt@example.test")!.data_json.trackingToken;
    const page = await env.app.inject({ method: "GET", url: `/u/${token}` });
    expect(page.body).toContain('<form method="post">');
    const post = await env.app.inject({
      method: "POST",
      url: `/u/${token}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(post.statusCode).toBe(200);

    // LPs don't see a scheduled update before its time.
    expect((await gp.c.ok("POST", `/v1/communications/${m1.id}/cancel`)).emailsRemoved).toBe(2);
    expect(await outbox(gp.orgId)).toHaveLength(0);

    // A second marketing send skips the unsubscribed contact; a transactional one still includes them.
    const { communication: m2 } = await gp.c.ok(
      "POST",
      "/v1/communications",
      { subject: "Deal 2", bodyMarkdown: "x", audience: { tags: ["newsletter"] }, isMarketing: true },
      201,
    );
    expect((await gp.c.ok("POST", `/v1/communications/${m2.id}/send`, {})).recipients).toBe(1);
    const { communication: t1 } = await gp.c.ok(
      "POST",
      "/v1/communications",
      { subject: "Notice", bodyMarkdown: "x", audience: { tags: ["newsletter"] } },
      201,
    );
    expect((await gp.c.ok("POST", `/v1/communications/${t1.id}/send`, {})).recipients).toBe(2);
  });
});
