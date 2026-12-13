// SPDX-License-Identifier: AGPL-3.0-only
/** DATA-01: CSV import dry run, all-or-nothing commit, idempotency, and batch rollback. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv, toRecords } from "../src/lib/csv";
import { type TestEnv, buildTestApp, gpWithMfa } from "./helpers";

describe("CSV parser", () => {
  it("handles quotes, escaped quotes, embedded newlines, CRLF, BOM and blank lines", () => {
    const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n1,2,3');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["x, y", 'he said "hi"', "line1\nline2"],
      ["1", "2", "3"],
    ]);
  });
  it("rejects an unterminated quote", () => expect(() => parseCsv('a\n"oops')).toThrow());
  it("maps headers case-insensitively and through a custom mapping", () => {
    const { records, unknownHeaders, missing } = toRecords(
      parseCsv("First Name,Surname,Notes\nPat,Lee,x"),
      ["first_name", "last_name", "email"],
      { last_name: "Surname" },
    );
    expect(records).toEqual([{ first_name: "Pat", last_name: "Lee" }]);
    expect(unknownHeaders).toEqual(["Notes"]);
    expect(missing).toEqual(["email"]);
  });
});

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

describe("imports", () => {
  it("contacts: dry run writes nothing, commit creates, re-commit is idempotent, rollback removes", async () => {
    const gp = await gpWithMfa(env.app);
    const csv =
      "first_name,last_name,email,tags,status\nPat,Lee,pat@example.test,vip;2024,prospect\nSam,Ray,sam@example.test,,\nDup,Row,PAT@example.test,,";

    const dry = await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: true });
    expect(dry).toMatchObject({ status: "dry_run", rows: 3, create: { contacts: 2 }, errors: [] });
    expect(dry.warnings.join()).toMatch(/duplicate email/);
    expect((await gp.c.ok("GET", "/v1/contacts")).items).toHaveLength(0);

    const commit = await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: false }, 201);
    expect(commit).toMatchObject({ status: "committed", create: { contacts: 2 } });
    const contacts = (await gp.c.ok("GET", "/v1/contacts")).items;
    expect(contacts.map((c: { email: string }) => c.email).sort()).toEqual([
      "pat@example.test",
      "sam@example.test",
    ]);
    expect(contacts.find((c: { email: string }) => c.email === "pat@example.test").tags).toEqual([
      "vip",
      "2024",
    ]);

    const again = await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: false });
    expect(again).toMatchObject({ batchId: commit.batchId, alreadyImported: true });
    expect((await gp.c.ok("GET", "/v1/contacts")).items).toHaveLength(2);

    expect((await gp.c.ok("POST", `/v1/imports/${commit.batchId}/rollback`)).rolledBack).toMatchObject({
      contacts: 2,
    });
    expect((await gp.c.ok("GET", "/v1/contacts")).items).toHaveLength(0);
    expect((await gp.c.call("POST", `/v1/imports/${commit.batchId}/rollback`)).statusCode).toBe(409);
    // After rollback the same file can be imported again.
    await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: false }, 201);
  });

  it("contacts: update existing previews changes, applies them, and rollback restores unedited fields", async () => {
    const gp = await gpWithMfa(env.app);
    const { contact } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Pat", lastName: "Lee", email: "pat@example.test", tags: ["vip"], status: "lead" },
      201,
    );
    const csv =
      "first_name,last_name,email,phone,tags,status\nPat,Lee-Ray,PAT@example.test,555-0100,vip;2025,Investor\nNew,Person,new@example.test,,,";

    // Without the option, existing contacts are left alone.
    const plain = await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: true });
    expect(plain).toMatchObject({ existing: { contacts: 1 }, update: { contacts: 0 }, changes: [] });

    const dry = await gp.c.ok("POST", "/v1/imports", {
      kind: "contacts",
      csv,
      dryRun: true,
      updateExisting: true,
    });
    expect(dry).toMatchObject({ create: { contacts: 1 }, update: { contacts: 1 }, errors: [] });
    expect(dry.changes).toEqual([
      {
        row: 1,
        email: "PAT@example.test",
        fields: {
          last_name: { from: "Lee", to: "Lee-Ray" },
          phone: { from: null, to: "555-0100" },
          tags: { from: ["vip"], to: ["vip", "2025"] },
          status: { from: "lead", to: "investor" },
        },
      },
    ]);
    let c = (await gp.c.ok("GET", `/v1/contacts/${contact.id}`)).contact;
    expect(c).toMatchObject({ lastName: "Lee", phone: null });

    // Positions imports can't use the option.
    expect(
      (await gp.c.call("POST", "/v1/imports", { kind: "positions", csv, updateExisting: true })).statusCode,
    ).toBe(400);

    const commit = await gp.c.ok(
      "POST",
      "/v1/imports",
      { kind: "contacts", csv, dryRun: false, updateExisting: true },
      201,
    );
    expect(commit).toMatchObject({ status: "committed", update: { contacts: 1 } });
    c = (await gp.c.ok("GET", `/v1/contacts/${contact.id}`)).contact;
    expect(c).toMatchObject({
      lastName: "Lee-Ray",
      phone: "555-0100",
      tags: ["vip", "2025"],
      status: "investor",
    });

    // The same file without the option is a separate import, and changes nothing more.
    const plainCommit = await gp.c.ok("POST", "/v1/imports", { kind: "contacts", csv, dryRun: false }, 201);
    expect(plainCommit.alreadyImported).toBeUndefined();
    expect(plainCommit.batchId).not.toBe(commit.batchId);

    // A later manual edit survives the rollback; other fields go back to what they were.
    await gp.c.ok("PATCH", `/v1/contacts/${contact.id}`, { phone: "555-0199" });
    const rb = await gp.c.ok("POST", `/v1/imports/${commit.batchId}/rollback`);
    expect(rb.rolledBack).toMatchObject({ contacts: 1, contactsRestored: 1 });
    c = (await gp.c.ok("GET", `/v1/contacts/${contact.id}`)).contact;
    expect(c).toMatchObject({ lastName: "Lee", phone: "555-0199", tags: ["vip"], status: "lead" });

    // Import history leaves out the change previews.
    const history = (await gp.c.ok("GET", "/v1/imports")).items;
    expect(history.every((b: { summary: object | null }) => !b.summary || !("changes" in b.summary))).toBe(
      true,
    );
  });

  it("positions: row errors block the whole commit; a clean file builds the cap table with ledgers", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await gp.c.ok("POST", "/v1/funds", { name: "Legacy Fund" }, 201);
    await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/classes`,
      { name: "A", unitPriceCents: "100", classOwnershipPct: "1" },
      201,
    );

    const bad = [
      "email,first_name,last_name,entity_name,entity_type,tax_id,fund,class,commitment,contributed,effective_date",
      'pat@example.test,Pat,Lee,Pat Lee,individual,123-45-6789,Legacy Fund,A,"$100,000.00",50000,2024-03-01',
      "sam@example.test,Sam,Ray,Ray Family Trust,trust,,Legacy Fund,B,10000,0,2024-03-01",
      "kim@example.test,Kim,Ng,Kim Ng,individual,,Legacy Fund,A,5000,6000,03/01/2024",
    ].join("\n");
    const rejected = await gp.c.call("POST", "/v1/imports", { kind: "positions", csv: bad, dryRun: false });
    expect(rejected.statusCode).toBe(422);
    const errs = rejected.json().errors.map((e: { row: number; field: string }) => `${e.row}:${e.field}`);
    expect(errs).toEqual(expect.arrayContaining(["2:class", "3:contributed", "3:effective_date"]));
    expect((await gp.c.ok("GET", "/v1/contacts")).items).toHaveLength(0);

    const good =
      bad.split("\n").slice(0, 2).join("\n") +
      "\npat@example.test,Pat,Lee,Pat Lee,individual,123456789,Legacy Fund,A,25000,25000,2024-06-01";
    const dry = await gp.c.ok("POST", "/v1/imports", { kind: "positions", csv: good, dryRun: true });
    // Same contact and same tax ID → one contact, one entity, two positions.
    expect(dry).toMatchObject({ create: { contacts: 1, entities: 1, positions: 2 }, errors: [] });
    const commit = await gp.c.ok("POST", "/v1/imports", { kind: "positions", csv: good, dryRun: false }, 201);

    const cap = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    expect(cap.positions).toHaveLength(2);
    expect(
      cap.positions.map((x: { commitmentCents: string; contributedCents: string }) => [
        x.commitmentCents,
        x.contributedCents,
      ]),
    ).toEqual([
      ["10000000", "5000000"],
      ["2500000", "2500000"],
    ]);

    // Once a capital call references an imported position, rollback is refused.
    const { capitalCall } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/capital-calls`,
      { mode: "pct_of_unfunded", pct: "1", dueDate: "2026-02-01" },
      201,
    );
    const refused = await gp.c.call("POST", `/v1/imports/${commit.batchId}/rollback`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("import_in_use");
    await gp.c.ok("DELETE", `/v1/capital-calls/${capitalCall.id}`);
    expect((await gp.c.ok("POST", `/v1/imports/${commit.batchId}/rollback`)).rolledBack).toMatchObject({
      positions: 2,
      entities: 1,
      contacts: 1,
      ledger: 4,
    });
    expect((await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`)).positions).toHaveLength(0);
  });
  it("ledger: imports historical contributions and distributions onto existing positions, and rolls back balances", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await gp.c.ok("POST", "/v1/funds", { name: "History Fund" }, 201);
    await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/classes`,
      { name: "A", unitPriceCents: "100", classOwnershipPct: "1" },
      201,
    );
    await gp.c.ok(
      "POST",
      "/v1/imports",
      {
        kind: "positions",
        dryRun: false,
        csv: "email,first_name,last_name,entity_name,tax_id,fund,class,commitment,contributed,effective_date\npat@example.test,Pat,Lee,Pat Lee,123-45-6789,History Fund,A,100000,0,2022-01-01",
      },
      201,
    );
    const csv = [
      "tax_id,email,entity_name,fund,class,type,date,amount,method",
      "123456789,,,History Fund,A,contribution,2022-01-15,60000,wire",
      ",pat@example.test,Pat Lee,History Fund,A,return_of_capital,2023-12-31,5000,ach",
      ",pat@example.test,Pat Lee,History Fund,A,profit,2023-12-31,1200.50,ach",
      "999-99-9999,,,History Fund,A,contribution,2022-01-15,1,wire",
    ].join("\n");
    const dry = await gp.c.call("POST", "/v1/imports", { kind: "ledger", csv, dryRun: true });
    expect(dry.json().errors).toEqual([
      { row: 4, field: null, message: "No matching position (import positions first)" },
    ]);

    const ok = csv.split("\n").slice(0, 4).join("\n");
    const commit = await gp.c.ok("POST", "/v1/imports", { kind: "ledger", csv: ok, dryRun: false }, 201);
    expect(commit.create.ledger).toBe(3);
    const cap = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    expect(cap.positions[0]).toMatchObject({ contributedCents: "6000000", unfundedCents: "4000000" });

    await gp.c.ok("POST", `/v1/imports/${commit.batchId}/rollback`);
    const after = await gp.c.ok("GET", `/v1/funds/${fund.id}/cap-table`);
    expect(after.positions[0]).toMatchObject({ contributedCents: "0", unfundedCents: "10000000" });
  });
  it("ledger: imported GP promote history feeds the catch-up of later distributions", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await gp.c.ok("POST", "/v1/funds", { name: "Promote Fund" }, 201);
    const { class: cls } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/classes`,
      { name: "A", unitPriceCents: "100", classOwnershipPct: "1" },
      201,
    );
    await gp.c.ok(
      "POST",
      "/v1/imports",
      {
        kind: "positions",
        dryRun: false,
        csv: "email,first_name,last_name,entity_name,fund,class,commitment,contributed,effective_date\nsol@example.test,Sol,Ray,Sol Ray,Promote Fund,A,1000000,1000000,2025-01-01",
      },
      201,
    );
    const tiers = [
      { id: "roc", type: "return_of_capital", classes: [cls.id] },
      { id: "pref", type: "preferred_return", classes: [cls.id], rate: "0.08" },
      { id: "catchup", type: "catch_up", classes: [cls.id], targetGpShare: "0.20" },
      { id: "split", type: "split", classes: [cls.id], gpShare: "0.20" },
    ];
    const { plan } = await gp.c.ok(
      "POST",
      `/v1/funds/${fund.id}/waterfall-plans`,
      { name: "W3", tiers },
      201,
    );
    const draft = async () =>
      (
        await gp.c.ok(
          "POST",
          `/v1/funds/${fund.id}/distributions`,
          { planId: plan.id, date: "2026-01-01", amountCents: "150000000" },
          201,
        )
      ).distribution.byTier;

    // W3 without history: the GP catches up $20,000.
    expect((await draft()).catchup).toEqual({ lpCents: "0", gpCents: "2000000" });

    // Missing class is fine for gp_promote rows; it's still required for investor rows.
    const csv =
      "fund,class,type,date,amount\nPromote Fund,,gp_promote,2025-06-30,20000\nPromote Fund,,profit,2025-06-30,1";
    const dry = await gp.c.call("POST", "/v1/imports", { kind: "ledger", csv, dryRun: true });
    expect(dry.json().errors).toContainEqual({ row: 2, field: "class", message: "Required" });
    const commit = await gp.c.ok(
      "POST",
      "/v1/imports",
      { kind: "ledger", csv: csv.split("\n").slice(0, 2).join("\n"), dryRun: false },
      201,
    );
    expect(commit.create.gpPromote).toBe(1);

    // $20,000 of promote already paid: no further catch-up; the rest splits 80/20.
    const withHistory = await draft();
    expect(withHistory.catchup).toBeUndefined();
    expect(withHistory.split).toEqual({ lpCents: "33600000", gpCents: "8400000" });

    await gp.c.ok("POST", `/v1/imports/${commit.batchId}/rollback`);
    expect((await draft()).catchup).toEqual({ lpCents: "0", gpCents: "2000000" });
  });
});
