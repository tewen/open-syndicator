// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Keyset pagination on (created_at, id) (spec §6.2: no OFFSET beyond page 1).
 * The cursor is an opaque base64url of the last row's sort key.
 */
export interface Cursor {
  createdAt: string;
  id: string;
}

/**
 * Rows must select `created_at::text AS _ck`: JS Dates only keep milliseconds, while Postgres keeps
 * microseconds, so a cursor built from a Date would repeat or skip rows.
 */
export function encodeCursor(row: { _ck: string; id: string }): string {
  return Buffer.from(JSON.stringify({ createdAt: row._ck, id: row.id })).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): Cursor | null {
  if (!cursor) return null;
  try {
    const c = JSON.parse(Buffer.from(cursor, "base64url").toString()) as Cursor;
    if (typeof c.createdAt !== "string" || typeof c.id !== "string") return null;
    if (!/^[0-9a-f-]{36}$/i.test(c.id) || !/^\d{4}-\d{2}-\d{2}[ T][\d:.+-]+$/.test(c.createdAt)) return null;
    return c;
  } catch {
    return null;
  }
}

export function page<T extends { _ck: string; id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}
