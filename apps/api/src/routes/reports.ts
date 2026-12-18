// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { withTenant, type Sql } from "@os/db";
import { HttpError, badRequest, mutate, notFound, read } from "../lib/context";
import { writeAudit } from "../lib/audit";
import {
  INLINE_ROW_LIMIT,
  REPORT_KINDS,
  type ReportKind,
  type ReportParams,
  countReport,
  runReport,
} from "../domain/reports";
import type { FieldCipher } from "../crypto/fieldEncryption";
import type { ObjectStore } from "../integrations/storage";
import { can, canAccessFund } from "../policy/policy";
import { camelRows } from "../lib/case";

/** RPT-01: CSV/XLSX exports and the CPA tax package. Large exports become background jobs. */

const requestSchema = z.object({
  kind: z.enum(REPORT_KINDS),
  format: z.enum(["csv", "xlsx"]).default("csv"),
  fundId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  taxYear: z.number().int().min(1990).max(2100).optional(),
  includeTaxIds: z.boolean().default(false),
});

export async function reportRoutes(app: FastifyInstance, deps: { store: ObjectStore }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { store } = deps;
  const cipher = app.config.cipher;

  /** report:export requires step-up; full tax IDs also need entity:reveal_tax_id. */
  r.post("/reports", { schema: { body: requestSchema } }, async (req, reply) => {
    const b = req.body;
    if (b.kind === "tax_package" && (!b.fundId || !b.taxYear))
      throw badRequest("The tax package needs a fund and a tax year");
    const out = await mutate(req, "report:export", async (tx, p, audit) => {
      if (b.includeTaxIds && !can(p, "entity:reveal_tax_id"))
        throw new HttpError(403, "forbidden", "You can't export full tax IDs");
      if (b.fundId && !canAccessFund(p, b.fundId)) throw notFound();
      if (b.fundId) {
        const [f] = await tx`SELECT 1 FROM funds WHERE id = ${b.fundId}`;
        if (!f) throw notFound();
      }
      const params: ReportParams = {
        fundId: b.fundId,
        from: b.from,
        to: b.to,
        taxYear: b.taxYear,
        includeTaxIds: b.includeTaxIds,
        allowedFunds: p.scopes.funds ?? null,
      };
      const count = await countReport(tx, b.kind, params);
      if (count > INLINE_ROW_LIMIT) {
        const [job] = await tx<{ id: string }[]>`
          INSERT INTO report_jobs (organization_id, kind, format, params_json, requested_by)
          VALUES (${p.organizationId}, ${b.kind}, ${b.format}, ${tx.json(params as never)}, ${p.userId}) RETURNING id`;
        await audit({
          action: "export",
          objectType: "report_job",
          objectId: job!.id,
          diffs: {
            kind: b.kind,
            format: b.format,
            rows: count,
            queued: true,
            full_identifiers: b.includeTaxIds,
          },
        });
        return { job: { id: job!.id, status: "queued", rows: count } };
      }
      const file = await runReport(tx, b.kind, b.format, params, { cipher, store, orgId: p.organizationId });
      await audit({
        action: "export",
        objectType: "report",
        objectId: null,
        diffs: {
          kind: b.kind,
          format: b.format,
          rows: file.rows,
          fund_id: b.fundId ?? null,
          full_identifiers: b.includeTaxIds,
        },
      });
      return { file };
    });
    if ("job" in out) return reply.status(202).send(out);
    return reply
      .type(out.file.contentType)
      .header("content-disposition", `attachment; filename="${out.file.filename}"`)
      .header("cache-control", "no-store")
      .header("x-row-count", String(out.file.rows))
      .send(Buffer.from(out.file.body));
  });

  r.get("/reports/jobs", async (req) =>
    read(req, "report:export", async (tx, p) => ({
      items: camelRows(
        await tx`SELECT id, kind, format, status, row_count, error, created_at, finished_at, expires_at FROM report_jobs
                      WHERE requested_by = ${p.userId} ORDER BY created_at DESC LIMIT 50`,
      ),
    })),
  );

  /** Only the requester can download their job's result, through a short-lived signed URL. */
  r.post("/reports/jobs/:id/download", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "report:export", async (tx, p, audit) => {
      const [j] = await tx<
        {
          id: string;
          status: string;
          storage_key: string | null;
          filename: string | null;
          requested_by: string;
          expires_at: Date;
        }[]
      >`
        SELECT id, status, storage_key, filename, requested_by, expires_at FROM report_jobs WHERE id = ${req.params.id}`;
      if (!j || j.requested_by !== p.userId) throw notFound();
      if (j.status !== "done" || !j.storage_key)
        throw new HttpError(409, "not_ready", "This export isn't ready yet");
      if (j.expires_at < new Date())
        throw new HttpError(410, "expired", "This export has expired; run it again");
      await audit({
        action: "read_sensitive",
        objectType: "report_job",
        objectId: j.id,
        diffs: { download: true },
      });
      return { url: await store.presignGet(j.storage_key, j.filename ?? "export"), expiresInSeconds: 300 };
    }),
  );
}

/** Worker side: generate a queued export and store it privately. */
export async function processReportJob(
  deps: { sql: Sql; store: ObjectStore; cipher: FieldCipher },
  orgId: string,
  jobId: string,
): Promise<void> {
  const { sql, store, cipher } = deps;
  const job = await withTenant(sql, { orgId, userId: null }, async (tx) => {
    const [j] = await tx<
      {
        id: string;
        kind: ReportKind;
        format: "csv" | "xlsx";
        params_json: ReportParams;
        requested_by: string;
      }[]
    >`
      UPDATE report_jobs SET status = 'running' WHERE id = ${jobId} AND status = 'queued'
      RETURNING id, kind, format, params_json, requested_by`;
    return j;
  });
  if (!job) return;
  try {
    // Run as the requester so audit entries and RLS context are attributable.
    await withTenant(sql, { orgId, userId: job.requested_by }, async (tx) => {
      const file = await runReport(tx, job.kind, job.format, job.params_json, { cipher, store, orgId });
      const ext = file.filename.split(".").pop();
      // One fixed prefix for every org, so a single bucket lifecycle rule can expire exports.
      const key = `exports/org/${orgId}/${job.id}.${ext}`;
      await store.put(key, file.body, file.contentType);
      await tx`UPDATE report_jobs SET status = 'done', row_count = ${file.rows}, storage_key = ${key}, filename = ${file.filename},
               content_type = ${file.contentType}, finished_at = now() WHERE id = ${job.id}`;
      await writeAudit(
        tx,
        { organizationId: orgId, actorUserId: job.requested_by, ip: null, userAgent: "worker" },
        {
          action: "export",
          objectType: "report_job",
          objectId: job.id,
          diffs: { kind: job.kind, rows: file.rows, completed: true },
        },
      );
      await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
               SELECT ${orgId}, u.email, 'report_ready', ${tx.json({ jobId: job.id, kind: job.kind })}, ${`report:${job.id}`}
               FROM users u WHERE u.id = ${job.requested_by}
               ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
    });
  } catch (e) {
    await withTenant(
      sql,
      { orgId, userId: null },
      (tx) =>
        tx`UPDATE report_jobs SET status = 'failed', error = ${(e as Error).message.slice(0, 500)}, finished_at = now() WHERE id = ${job.id}`,
    );
    throw e;
  }
}
