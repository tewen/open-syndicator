// SPDX-License-Identifier: AGPL-3.0-only
/**
 * E0.2 DoD / PLT-01 AC: a user in org A gets zero rows from org B on every tenant table,
 * and the build fails if any table lacks an RLS policy.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, migrate, withTenant, type Sql } from "../src";
import { seedOrg } from "./fixtures";

const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL!;
const APP_URL = process.env.TEST_DATABASE_URL!;

/** Global (non-tenant) tables, each with a reason. Adding a table here needs review. */
const GLOBAL_TABLES: Record<string, string> = {
  schema_migrations: "migration bookkeeping, not granted to os_app",
  users: "global identity so one LP login spans sponsors (PORT-02)",
  webauthn_credentials: "belongs to a global user",
  sessions: "belongs to a global user",
  password_resets: "belongs to a global user",
};

let owner: Sql;
let app: Sql;
let a: { orgId: string; userId: string };
let b: { orgId: string; userId: string };

beforeAll(async () => {
  await migrate(OWNER_URL, () => {});
  owner = createPool(OWNER_URL, { max: 2 });
  app = createPool(APP_URL, { max: 2 });
  const suffix = Date.now().toString(36);
  a = await seedOrg(owner, `org-a-${suffix}`);
  b = await seedOrg(owner, `org-b-${suffix}`);
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
});

async function tables(): Promise<
  { name: string; tenant: boolean; rls: boolean; forced: boolean; policies: number }[]
> {
  return owner`
    SELECT c.relname AS name,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped)
             OR c.relname = 'organizations' AS tenant,
           c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
    ORDER BY c.relname`;
}

describe("RLS coverage", () => {
  it("every table is either a forced-RLS tenant table or an allow-listed global table", async () => {
    const problems: string[] = [];
    for (const t of await tables()) {
      if (t.name in GLOBAL_TABLES) continue;
      if (!t.tenant) problems.push(`${t.name}: no organization_id and not allow-listed as global`);
      else if (!t.rls || !t.forced || t.policies === 0)
        problems.push(`${t.name}: RLS not enabled+forced with a policy`);
    }
    expect(problems).toEqual([]);
  });

  it("the app role does not own tables and cannot bypass RLS", async () => {
    const [role] = await app<{ rolbypassrls: boolean; rolsuper: boolean }[]>`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false });
    const owned =
      await app`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`;
    expect(owned).toHaveLength(0);
  });
});

describe("cross-tenant isolation", () => {
  it("org A sees zero org B rows in every tenant table", async () => {
    const tenantTables = (await tables())
      .filter((t) => t.tenant && t.name !== "organizations")
      .map((t) => t.name);
    expect(tenantTables.length).toBeGreaterThan(20);
    for (const table of tenantTables) {
      const [counts] = await withTenant(app, { orgId: a.orgId, userId: a.userId }, (tx) =>
        tx.unsafe<{ total: number; foreign: number }[]>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE organization_id <> $1)::int AS foreign FROM ${table}`,
          [a.orgId],
        ),
      );
      expect({ table, foreign: counts!.foreign }).toEqual({ table, foreign: 0 });
      expect({ table, seeded: counts!.total > 0 }).toEqual({ table, seeded: true });
    }
  });

  it("org A sees only its own organization row", async () => {
    const rows = await withTenant(
      app,
      { orgId: a.orgId, userId: a.userId },
      (tx) => tx`SELECT id FROM organizations`,
    );
    expect(rows.map((r) => r.id)).toEqual([a.orgId]);
  });

  it("no tenant context means no rows", async () => {
    const rows = await withTenant(app, { orgId: null, userId: null }, (tx) => tx`SELECT id FROM contacts`);
    expect(rows).toHaveLength(0);
  });

  it("cannot insert a row into another tenant", async () => {
    await expect(
      withTenant(
        app,
        { orgId: a.orgId, userId: a.userId },
        (tx) =>
          tx`INSERT INTO contacts (organization_id, first_name, last_name) VALUES (${b.orgId}, 'X', 'Y')`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot move a row into another tenant", async () => {
    await expect(
      withTenant(
        app,
        { orgId: a.orgId, userId: a.userId },
        (tx) => tx`UPDATE contacts SET organization_id = ${b.orgId}`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cross-tenant fuzz: random org/user contexts never see foreign rows", async () => {
    const orgs = [a.orgId, b.orgId];
    for (let i = 0; i < 20; i++) {
      const org = orgs[i % 2]!;
      const rows = await withTenant(
        app,
        { orgId: org, userId: i % 3 === 0 ? b.userId : a.userId },
        (tx) =>
          tx<{ organization_id: string }[]>`
          SELECT organization_id FROM contacts UNION ALL SELECT organization_id FROM positions
          UNION ALL SELECT organization_id FROM documents UNION ALL SELECT organization_id FROM audit_log`,
      );
      expect(rows.every((r) => r.organization_id === org)).toBe(true);
    }
  });

  it("a user can list their own memberships across orgs, but not other users' memberships", async () => {
    const rows = await withTenant(
      app,
      { orgId: null, userId: a.userId },
      (tx) => tx<{ user_id: string }[]>`SELECT user_id FROM memberships`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.user_id === a.userId)).toBe(true);
  });
});

describe("audit log", () => {
  it("is append-only for the app role", async () => {
    await expect(
      withTenant(app, { orgId: a.orgId, userId: a.userId }, (tx) => tx`UPDATE audit_log SET action = 'x'`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(app, { orgId: a.orgId, userId: a.userId }, (tx) => tx`DELETE FROM audit_log`),
    ).rejects.toThrow(/permission denied/);
  });

  it("is append-only even for the owner", async () => {
    await expect(owner`UPDATE audit_log SET action = 'x' WHERE organization_id = ${a.orgId}`).rejects.toThrow(
      /append-only/,
    );
  });

  it("chains hashes per organization", async () => {
    await withTenant(app, { orgId: a.orgId, userId: a.userId }, async (tx) => {
      await tx`INSERT INTO audit_log (organization_id, actor_user_id, action, object_type) VALUES (${a.orgId}, ${a.userId}, 'update', 'contact')`;
      await tx`INSERT INTO audit_log (organization_id, actor_user_id, action, object_type) VALUES (${a.orgId}, ${a.userId}, 'update', 'contact')`;
    });
    const rows = await withTenant(
      app,
      { orgId: a.orgId, userId: a.userId },
      (tx) =>
        tx<
          { seq: bigint; prev_hash: Buffer; hash: Buffer }[]
        >`SELECT seq, prev_hash, hash FROM audit_log ORDER BY seq`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]!.seq).toBe(rows[i - 1]!.seq + 1n);
      expect(Buffer.compare(rows[i]!.prev_hash, rows[i - 1]!.hash)).toBe(0);
    }
  });
});

describe("domain constraints", () => {
  it("an SDIRA entity requires custodian name and custodian tax ID (CRM-01 AC)", async () => {
    await expect(
      withTenant(
        app,
        { orgId: a.orgId, userId: a.userId },
        (tx) =>
          tx`INSERT INTO investing_entities (organization_id, type, legal_name) VALUES (${a.orgId}, 'sdira', 'Pat IRA')`,
      ),
    ).rejects.toThrow(/sdira_requires_custodian/);
  });

  it("a 506(b) offering can never be published publicly", async () => {
    await expect(
      withTenant(
        app,
        { orgId: a.orgId, userId: a.userId },
        (tx) => tx`UPDATE offerings SET status = 'published' WHERE exemption = '506b'`,
      ),
    ).rejects.toThrow(/b_never_public/);
  });

  it("the position ledger is append-only for the app role", async () => {
    await expect(
      withTenant(
        app,
        { orgId: a.orgId, userId: a.userId },
        (tx) => tx`UPDATE position_ledger_entries SET amount_cents = 1`,
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
