// SPDX-License-Identifier: AGPL-3.0-only
/** RPT-01: CSV/XLSX exports, CPA tax package, step-up, and background jobs over 5,000 rows. */
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processReportJob } from "../src/routes/reports";
import { buildXlsx } from "../src/lib/xlsx";
import { type TestEnv, buildTestApp, gpWithMfa, seedFund } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

describe("xlsx writer", () => {
  it("produces a valid package with inline strings (never formulas) and numbers", () => {
    const files = unzipSync(
      buildXlsx(
        "Cap table",
        ["Name", "Amount"],
        [
          ['=HYPERLINK("x")', 12.5],
          ["A & B <c>", null],
        ],
      ),
    );
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t></is></c>',
    );
    expect(sheet).toContain('<c r="B2"><v>12.5</v></c>');
    expect(sheet).toContain("A &amp; B &lt;c&gt;");
  });
});

describe("reports", () => {
  it("exports the cap table as CSV and XLSX with ownership, behind step-up", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await seedFund(env, gp.c, [
      { name: "alice", amountCents: "60000000", fundedCents: "60000000", date: "2025-01-01" },
      { name: "bob", amountCents: "40000000", fundedCents: "20000000", date: "2025-01-02" },
    ]);
    const res = await gp.c.call("POST", "/v1/reports", { kind: "cap_table", fundId: fund.id });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const lines = res.body.trim().split("\r\n");
    expect(lines[0]).toBe(
      "Fund,Class,Investing entity,Units,Commitment,Contributed,Unfunded,Ownership %,Effective date",
    );
    expect(lines[1]).toContain("alice LP");
    expect(lines[1]).toContain("600000.00,600000.00,0.00,60.0000,2025-01-01");
    expect(lines[2]).toContain("400000.00,200000.00,200000.00,40.0000");

    const x = await gp.c.call("POST", "/v1/reports", { kind: "investor_list", format: "xlsx" });
    expect(x.headers["content-type"]).toContain("spreadsheetml");
    expect(Object.keys(unzipSync(new Uint8Array(x.rawPayload)))).toContain("xl/worksheets/sheet1.xml");

    // Step-up is enforced: expire it and the export is refused.
    await env.sql`UPDATE sessions SET step_up_at = now() - interval '1 hour' WHERE user_id = ${gp.userId}`.catch(
      async () => {
        const { createPool } = await import("@os/db");
        const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
        await owner`UPDATE sessions SET step_up_at = now() - interval '1 hour' WHERE user_id = ${gp.userId}`;
        await owner.end();
      },
    );
    const stale = await gp.c.call("POST", "/v1/reports", { kind: "cap_table", fundId: fund.id });
    expect(stale.json().error.code).toBe("step_up_required");
  });

  it("builds a CPA tax package ZIP with masked tax IDs by default, year activity and K-1s", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "carol", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
    ]);
    await gp.c.ok("PATCH", `/v1/entities/${positions.carol!.entityId}`, { taxId: "123-45-6789" });
    const res = await gp.c.call("POST", "/v1/reports", {
      kind: "tax_package",
      fundId: fund.id,
      taxYear: 2025,
    });
    expect(res.statusCode).toBe(200);
    const files = unzipSync(new Uint8Array(res.rawPayload));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        "investor-summary.csv",
        "investor-summary.xlsx",
        "contributions.csv",
        "distributions.csv",
        "README.txt",
      ]),
    );
    const summary = strFromU8(files["investor-summary.csv"]!);
    expect(summary).toContain("***-**-6789");
    expect(summary).not.toContain("123-45-6789");
    expect(summary).toContain("100000.00,100000.00,0.00,0.00,0.00,100000.00");

    const full = await gp.c.call("POST", "/v1/reports", {
      kind: "tax_package",
      fundId: fund.id,
      taxYear: 2025,
      includeTaxIds: true,
    });
    expect(strFromU8(unzipSync(new Uint8Array(full.rawPayload))["investor-summary.csv"]!)).toContain(
      "123-45-6789",
    );
    const audit = await gp.c.ok("GET", "/v1/audit?objectType=report");
    // The unmasked export is recorded (the key avoids the audit masker's tax_id pattern).
    expect(
      audit.items.some((a: { diffs: { full_identifiers?: boolean } }) => a.diffs.full_identifiers === true),
    ).toBe(true);
  });

  it("queues exports over 5,000 rows and the worker stores a downloadable result", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "dan", amountCents: "10000000", fundedCents: "0", date: "2025-01-01" },
    ]);
    const { createPool } = await import("@os/db");
    const owner = createPool(process.env.TEST_DATABASE_OWNER_URL!, { max: 1 });
    await owner`
      INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents)
      SELECT ${gp.orgId}, ${positions.dan!.positionId}, 'contribution', '2025-02-01'::date + (g % 300), 1
      FROM generate_series(1, 5001) g`;
    await owner.end();

    const res = await gp.c.call("POST", "/v1/reports", { kind: "contributions", fundId: fund.id });
    expect(res.statusCode).toBe(202);
    const { job } = res.json();
    expect(job).toMatchObject({ status: "queued", rows: 5001 });
    expect((await gp.c.call("POST", `/v1/reports/jobs/${job.id}/download`)).statusCode).toBe(409);

    await processReportJob({ sql: env.sql, store: env.store, cipher: env.config.cipher }, gp.orgId, job.id);
    const jobs = await gp.c.ok("GET", "/v1/reports/jobs");
    expect(jobs.items[0]).toMatchObject({ id: job.id, status: "done", row_count: 5001 });
    const dl = await gp.c.ok("POST", `/v1/reports/jobs/${job.id}/download`);
    expect(dl.url).toMatch(/expires=300/);
    const key = new URL(dl.url.replace("memory://get/", "http://x/")).pathname.slice(1).split("?")[0]!;
    const csv = strFromU8(await env.store.get(key));
    expect(csv.trim().split("\r\n")).toHaveLength(5002);
  });
});
