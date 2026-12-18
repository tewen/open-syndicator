// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { HttpError, mutate, read } from "../lib/context";
import type { Principal } from "../policy/policy";

/** PLT-04: read, verify and export the audit log. */

interface AuditRow {
  id: string;
  seq: bigint;
  actor_user_id: string | null;
  action: string;
  object_type: string;
  object_id: string | null;
  field_diffs_json: unknown;
  ip: string | null;
  user_agent: string | null;
  at: Date;
  prev_hash: Buffer;
  hash: Buffer;
}

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The full log spans every fund and holds investor details, so members limited to some funds,
 * offerings or document categories can't read or export it. They see their funds' activity on
 * the dashboard instead, which maps each entry to a fund.
 */
function requireUnscoped(p: Principal) {
  const { funds, offerings, docCategories } = p.scopes;
  if (funds || offerings || docCategories)
    throw new HttpError(
      403,
      "audit_scoped",
      "The full audit log is only available to members with access to every fund",
    );
}

export async function auditRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    "/audit",
    {
      schema: {
        querystring: z.object({
          objectType: z.string().max(50).optional(),
          objectId: z.uuid().optional(),
          beforeSeq: z.coerce.bigint().optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
      },
    },
    async (req) =>
      read(req, "audit:read", async (tx, p) => {
        requireUnscoped(p);
        const q = req.query;
        const rows = await tx<AuditRow[]>`
          SELECT * FROM audit_log WHERE true
            ${q.objectType ? tx`AND object_type = ${q.objectType}` : tx``}
            ${q.objectId ? tx`AND object_id = ${q.objectId}` : tx``}
            ${q.beforeSeq ? tx`AND seq < ${q.beforeSeq.toString()}` : tx``}
          ORDER BY seq DESC LIMIT ${q.limit}`;
        return {
          items: rows.map((a) => ({
            seq: a.seq,
            actorUserId: a.actor_user_id,
            action: a.action,
            objectType: a.object_type,
            objectId: a.object_id,
            diffs: a.field_diffs_json,
            ip: a.ip,
            at: a.at,
            hash: a.hash.toString("hex"),
          })),
        };
      }),
  );

  /** Walk the chain and confirm each entry's prev_hash equals its predecessor's hash. */
  r.get("/audit/verify", async (req) =>
    read(req, "audit:read", async (tx, p) => {
      requireUnscoped(p);
      const rows = await tx<{ seq: bigint; prev_hash: Buffer; hash: Buffer }[]>`
        SELECT seq, prev_hash, hash FROM audit_log ORDER BY seq`;
      let prev: Buffer = Buffer.alloc(0);
      let expectedSeq = 1n;
      for (const row of rows) {
        if (row.seq !== expectedSeq || !row.prev_hash.equals(prev)) {
          return { ok: false, brokenAtSeq: row.seq, entries: rows.length };
        }
        prev = row.hash;
        expectedSeq++;
      }
      return { ok: true, entries: rows.length, head: prev.toString("hex") };
    }),
  );

  /** CSV export for auditors. Requires step-up and is itself audited. */
  r.get("/audit/export.csv", async (req, reply) => {
    const csv = await mutate(req, "audit:export", async (tx, p, audit) => {
      requireUnscoped(p);
      const rows = await tx<AuditRow[]>`SELECT * FROM audit_log ORDER BY seq`;
      const header = [
        "seq",
        "at",
        "actor_user_id",
        "action",
        "object_type",
        "object_id",
        "field_diffs",
        "ip",
        "prev_hash",
        "hash",
      ];
      const lines = [header.join(",")].concat(
        rows.map((a) =>
          [
            a.seq.toString(),
            a.at.toISOString(),
            a.actor_user_id,
            a.action,
            a.object_type,
            a.object_id,
            a.field_diffs_json,
            a.ip,
            a.prev_hash.toString("hex"),
            a.hash.toString("hex"),
          ]
            .map(csvCell)
            .join(","),
        ),
      );
      const body = lines.join("\r\n") + "\r\n";
      await audit({
        action: "export",
        objectType: "audit_log",
        diffs: { rows: rows.length, sha256: createHash("sha256").update(body).digest("hex") },
      });
      return body;
    });
    return reply
      .type("text/csv")
      .header("content-disposition", 'attachment; filename="audit-log.csv"')
      .send(csv);
  });
}
