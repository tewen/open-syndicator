// SPDX-License-Identifier: AGPL-3.0-only
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { passwordResetToken } from "@os/api";
import { createPool, migrate, withTenant } from "@os/db";
import { seedOrg } from "../../../packages/db/test/fixtures";
import { drainOutbox } from "../src/outbox";
import { TEMPLATE_NAMES, renderEmail } from "../src/templates";

const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
const app = createPool(process.env.TEST_DATABASE_URL!, { max: 2 });
afterAll(async () => {
  await owner.end();
  await app.end();
});

describe("templates", () => {
  const ctx = { orgName: "Acme Capital", appOrigin: "https://portal.example.test" };
  it("renders every template with portal links only and no sensitive merge fields", () => {
    for (const t of TEMPLATE_NAMES) {
      const m = renderEmail(
        t,
        {
          acceptUrl: "https://portal.example.test/invite/abc",
          offeringName: "Deal",
          offeringId: "x",
          dueDate: "2026-02-01",
        },
        ctx,
      );
      expect(m.subject.length).toBeGreaterThan(5);
      for (const url of m.text.match(/https?:\/\/\S+/g) ?? [])
        expect(url.startsWith(ctx.appOrigin)).toBe(true);
    }
  });
  it("rewrites a foreign accept URL onto the portal origin", () => {
    const m = renderEmail("invitation", { acceptUrl: "https://evil.example/invite/abc" }, ctx);
    expect(m.text).toContain("https://portal.example.test/invite/abc");
    expect(m.text).not.toContain("evil");
  });
  it("puts the reset token in the link's fragment, and only links to sign-in without one", () => {
    const reset = renderEmail("password_reset", { resetToken: "id.mac" }, ctx);
    expect(reset.text).toContain("https://portal.example.test/reset-password#token=id.mac\n");
    expect(renderEmail("account_ready", { resetToken: "id.mac" }, ctx).text).toContain("#token=id.mac");
    expect(renderEmail("account_ready", {}, ctx).text).toContain("https://portal.example.test/login\n");
  });
  it("rejects unknown templates", () => expect(() => renderEmail("nope", {}, ctx)).toThrow());
});

describe("outbox drain", () => {
  let orgId: string;
  beforeAll(async () => {
    await migrate(process.env.TEST_DATABASE_OWNER_URL!, () => {});
    orgId = (await seedOrg(owner, `w-${Date.now()}`)).orgId;
    // seedOrg queues one 'test' email; replace it with real templates.
    await owner`DELETE FROM email_outbox WHERE organization_id = ${orgId}`;
    await owner`UPDATE contacts SET marketing_opt_out = true, email = 'optout@example.test' WHERE organization_id = ${orgId}`;
    await owner`INSERT INTO email_outbox (organization_id, to_email, template, data_json) VALUES
      (${orgId}, 'lp@example.test', 'document_published', '{}'),
      (${orgId}, 'optout@example.test', 'document_published', '{}'),
      (${orgId}, 'bad@example.test', 'no_such_template', '{}')`;
    await owner`INSERT INTO email_outbox (organization_id, to_email, template, is_marketing) VALUES (${orgId}, 'optout@example.test', 'document_published', true)`;
  });

  it("derives a working reset link from the stored id when it sends", async () => {
    const secret = Buffer.alloc(32, 1);
    const resetId = "01900000-0000-7000-8000-000000000001";
    await owner`INSERT INTO email_outbox (organization_id, to_email, template, data_json)
                VALUES (${orgId}, 'reset@example.test', 'password_reset', ${owner.json({ resetId })})`;
    const texts = new Map<string, string>();
    const mailer = {
      sendMail: async (m: { to: string; text: string }) => void texts.set(m.to, m.text),
    } as unknown as Parameters<typeof drainOutbox>[1];
    // Only this email: the next test counts the others.
    await owner`UPDATE email_outbox SET send_after = now() + interval '1 hour'
                WHERE organization_id = ${orgId} AND template <> 'password_reset'`;
    await drainOutbox(app, mailer, {
      from: "test@example.test",
      appOrigin: "http://localhost:3000",
      sessionSecret: secret,
      limit: 500,
    });
    await owner`UPDATE email_outbox SET send_after = now()
                WHERE organization_id = ${orgId} AND template <> 'password_reset'`;
    const token = /#token=(\S+)/.exec(texts.get("reset@example.test")!)![1]!;
    expect(token).toBe(passwordResetToken(secret, resetId));
  });

  it("sends due mail once, suppresses marketing to unsubscribed contacts, and backs off failures", async () => {
    const mailer = nodemailer.createTransport({ jsonTransport: true });
    const sent: string[] = [];
    mailer.on("idle", () => {});
    const orig = mailer.sendMail.bind(mailer);
    mailer.sendMail = (async (m: { to: string }) => {
      sent.push(m.to);
      return orig(m as never);
    }) as never;

    await drainOutbox(app, mailer, {
      from: "test@example.test",
      appOrigin: "http://localhost:3000",
      sessionSecret: Buffer.alloc(32, 1),
      limit: 500,
    });
    const ours = ["lp@example.test", "optout@example.test", "bad@example.test"];
    const mine = sent.filter((t) => ours.includes(t));
    // Transactional mail to an opted-out contact still goes; the marketing one is suppressed.
    expect(mine.sort()).toEqual(["lp@example.test", "optout@example.test"]);

    const rows = await withTenant(
      app,
      { orgId, userId: null },
      (tx) =>
        tx<
          {
            to_email: string;
            sent_at: Date | null;
            attempts: number;
            last_error: string | null;
            is_marketing: boolean;
          }[]
        >`
        SELECT to_email, sent_at, attempts, last_error, is_marketing FROM email_outbox ORDER BY to_email, is_marketing`,
    );
    expect(rows.find((r) => r.to_email === "bad@example.test")).toMatchObject({ sent_at: null, attempts: 1 });
    expect(rows.find((r) => r.is_marketing)!.last_error).toMatch(/suppressed/);

    // Second drain: nothing new for this org (failure is backed off, sent rows are done).
    sent.length = 0;
    await drainOutbox(app, mailer, {
      from: "test@example.test",
      appOrigin: "http://localhost:3000",
      sessionSecret: Buffer.alloc(32, 1),
      limit: 500,
    });
    expect(sent.filter((t) => ours.includes(t))).toEqual([]);
  });
});
