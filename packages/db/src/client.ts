// SPDX-License-Identifier: AGPL-3.0-only
import postgres from "postgres";

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

export interface TenantContext {
  orgId: string | null;
  userId: string | null;
}

/** Create the app connection pool. It must connect as the non-owner `os_app` role (PLT-01). */
export function createPool(url: string, opts: { max?: number } = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 10,
    onnotice: () => {},
    types: { bigint: postgres.BigInt },
  });
}

/**
 * Run `fn` in a transaction with the tenant context set via SET LOCAL, so RLS policies filter every
 * query to the organization (PLT-01 rule: every query runs inside a transaction that sets app.org_id).
 * The settings vanish at COMMIT/ROLLBACK, so pooled connections never leak a tenant.
 */
export async function withTenant<T>(sql: Sql, ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return (await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.org_id', ${ctx.orgId ?? ""}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true)`;
    return fn(tx);
  })) as T;
}

/** The single row of a query that always returns exactly one row (e.g. an aggregate). */
export function one<T>(rows: readonly T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error("Expected one row, got none");
  return row;
}
