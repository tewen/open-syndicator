// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { unzipSync } from "fflate";
import { extractText } from "unpdf";
import { one, withTenant, type Sql, type Tx } from "@os/db";
import { badRequest, conflict, mutate, notFound, read } from "../lib/context";
import { writeAudit } from "../lib/audit";
import { matchK1 } from "../domain/k1match";
import type { FieldCipher } from "../crypto/fieldEncryption";
import { type MalwareScanner, type ObjectStore, PdfOnlyScanner } from "../integrations/storage";
import { canAccessFund, canSeeDocCategory, type Principal } from "../policy/policy";
import { lpEntityIds } from "./raise";
import { camelRow, camelRows } from "../lib/case";

/** DOC-01 document vault and DOC-02 bulk K-1 upload with auto-matching. */

const scopeSchema = z.enum(["org", "fund", "offering", "entity", "position"]);
const categorySchema = z.enum(["k1", "sub_doc", "report", "notice", "other"]);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_FILES = 5000;

interface DocRow {
  id: string;
  scope: string;
  scope_id: string | null;
  category: string;
  title: string;
  tax_year: number | null;
  storage_key: string;
  content_type: string;
  size_bytes: bigint | null;
  sha256: Buffer;
  scan_status: string;
  review_status: string;
  published_at: Date | null;
  superseded_by: string | null;
  fund_id: string | null;
  created_at: Date;
}

const docOut = (d: DocRow) => ({
  id: d.id,
  scope: d.scope,
  scopeId: d.scope_id,
  category: d.category,
  title: d.title,
  taxYear: d.tax_year,
  contentType: d.content_type,
  sizeBytes: d.size_bytes,
  sha256: d.sha256.toString("hex"),
  scanStatus: d.scan_status,
  reviewStatus: d.review_status,
  publishedAt: d.published_at,
  supersededBy: d.superseded_by,
  fundId: d.fund_id,
  createdAt: d.created_at,
});

/**
 * Can this LP principal see the document? Unpublished, unscanned or superseded documents are never
 * visible to LPs (DOC-01 AC). Scope decides which investors it belongs to.
 */
async function lpCanSee(tx: Tx, p: Principal, d: DocRow, entityIds: string[]): Promise<boolean> {
  if (!d.published_at || d.scan_status !== "clean" || d.superseded_by) return false;
  if (!canSeeDocCategory(p, d.category)) return false;
  switch (d.scope) {
    case "org":
      return p.role === "lp_investor";
    case "entity":
      return d.scope_id !== null && entityIds.includes(d.scope_id);
    case "position": {
      const [x] =
        await tx`SELECT 1 FROM positions WHERE id = ${d.scope_id} AND entity_id = ANY(${entityIds}::uuid[])`;
      return !!x;
    }
    case "fund": {
      const [x] =
        await tx`SELECT 1 FROM positions WHERE fund_id = ${d.scope_id} AND entity_id = ANY(${entityIds}::uuid[])`;
      return !!x;
    }
    case "offering": {
      const [x] =
        await tx`SELECT 1 FROM offering_access WHERE offering_id = ${d.scope_id} AND contact_id = ${p.contactId ?? null}`;
      return !!x;
    }
  }
  return false;
}

async function scopeExists(tx: Tx, scope: string, scopeId: string | null): Promise<boolean> {
  if (scope === "org") return scopeId === null;
  if (!scopeId) return false;
  const table = { fund: "funds", offering: "offerings", entity: "investing_entities", position: "positions" }[
    scope
  ]!;
  const [x] = await tx.unsafe(`SELECT 1 FROM ${table} WHERE id = $1`, [scopeId]);
  return !!x;
}

/** Notify the owners/signers of entities that a document was published. Links only, no content. */
async function notifyEntityOwners(
  tx: Tx,
  orgId: string,
  documentId: string,
  entityIds: string[],
  template: string,
) {
  const rows = await tx<{ email: string }[]>`
    SELECT DISTINCT c.email FROM contact_entity_roles r JOIN contacts c ON c.id = r.contact_id
    WHERE r.entity_id = ANY(${entityIds}::uuid[]) AND r.role IN ('owner', 'signer', 'delegate') AND c.email IS NOT NULL`;
  for (const r of rows) {
    await tx`INSERT INTO email_outbox (organization_id, to_email, template, data_json, dedupe_key)
             VALUES (${orgId}, ${r.email}, ${template}, ${tx.json({ documentId })}, ${`doc:${documentId}:${r.email}`})
             ON CONFLICT (organization_id, dedupe_key) DO NOTHING`;
  }
  return rows.length;
}

export interface DocumentDeps {
  store: ObjectStore;
  scanner: MalwareScanner;
}

export async function documentRoutes(app: FastifyInstance, deps: DocumentDeps) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { store, scanner } = deps;

  // ---------------- GP: upload, publish, list ----------------
  r.post(
    "/documents/upload-url",
    {
      schema: {
        body: z.object({
          scope: scopeSchema,
          scopeId: z.uuid().nullish(),
          category: categorySchema,
          title: z.string().min(1).max(200),
          taxYear: z.number().int().min(1990).max(2100).nullish(),
          contentType: z.enum(["application/pdf"]),
          sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "document:write", async (tx, p, audit) => {
        const b = req.body;
        if (!(await scopeExists(tx, b.scope, b.scopeId ?? null))) throw notFound();
        if (b.scope === "fund" && b.scopeId && !canAccessFund(p, b.scopeId)) throw notFound();
        const [d] = await tx<{ id: string }[]>`
          INSERT INTO documents (organization_id, scope, scope_id, category, title, tax_year, storage_key, content_type, size_bytes, sha256, uploaded_by,
                                 fund_id)
          VALUES (${p.organizationId}, ${b.scope}, ${b.scopeId ?? null}, ${b.category}, ${b.title}, ${b.taxYear ?? null}, '', ${b.contentType},
                  ${b.sizeBytes}, ${Buffer.from(b.sha256, "hex")}, ${p.userId}, ${b.scope === "fund" ? (b.scopeId ?? null) : null})
          RETURNING id`;
        const key = `org/${p.organizationId}/docs/${d!.id}.pdf`;
        await tx`UPDATE documents SET storage_key = ${key} WHERE id = ${d!.id}`;
        await audit({
          action: "create",
          objectType: "document",
          objectId: d!.id,
          diffs: { scope: b.scope, category: b.category, title: b.title },
        });
        return {
          documentId: d!.id,
          uploadUrl: await store.presignPut(key, b.contentType),
          expiresInSeconds: 300,
        };
      });
      return reply.status(201).send(out);
    },
  );

  /** After the browser PUTs the file: verify size and hash, then scan. */
  r.post("/documents/:id/complete", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "document:write", async (tx, _p, audit) => {
      const [d] = await tx<DocRow[]>`SELECT * FROM documents WHERE id = ${req.params.id} FOR UPDATE`;
      if (!d) throw notFound();
      if (d.scan_status !== "pending") throw conflict("Upload already completed");
      const body = await store.get(d.storage_key).catch(() => null);
      if (!body) throw badRequest("The file hasn't been uploaded yet");
      const sha = createHash("sha256").update(body).digest();
      if (!sha.equals(d.sha256) || BigInt(body.length) !== d.size_bytes)
        throw badRequest("Uploaded file doesn't match its declared size and hash");
      const scan = await scanner.scan(body);
      await tx`UPDATE documents SET scan_status = ${scan} WHERE id = ${d.id}`;
      await audit({ action: "update", objectType: "document", objectId: d.id, diffs: { scan_status: scan } });
      return { scanStatus: scan };
    }),
  );

  r.post(
    "/documents/:id/publish",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ notify: z.boolean().default(true) }).default({ notify: true }),
      },
    },
    async (req) =>
      mutate(req, "document:publish", async (tx, p, audit) => {
        const [d] = await tx<DocRow[]>`SELECT * FROM documents WHERE id = ${req.params.id} FOR UPDATE`;
        if (!d) throw notFound();
        if (d.scan_status !== "clean") throw conflict("Only scanned, clean documents can be published");
        const [org] = await tx<
          { require_document_review: boolean }[]
        >`SELECT require_document_review FROM organizations WHERE id = ${p.organizationId}`;
        if (org!.require_document_review && d.review_status !== "approved")
          throw conflict("This document needs reviewer approval before publishing");
        await tx`UPDATE documents SET published_at = now() WHERE id = ${d.id}`;
        let notified = 0;
        if (req.body.notify) {
          const entityIds =
            d.scope === "entity"
              ? [d.scope_id!]
              : d.scope === "position"
                ? (
                    await tx<
                      { entity_id: string }[]
                    >`SELECT entity_id FROM positions WHERE id = ${d.scope_id}`
                  ).map((x) => x.entity_id)
                : d.scope === "fund"
                  ? (
                      await tx<
                        { entity_id: string }[]
                      >`SELECT DISTINCT entity_id FROM positions WHERE fund_id = ${d.scope_id}`
                    ).map((x) => x.entity_id)
                  : [];
          notified = await notifyEntityOwners(tx, p.organizationId, d.id, entityIds, "document_published");
        }
        await audit({
          action: "state_change",
          objectType: "document",
          objectId: d.id,
          diffs: { published: true, notified },
        });
        return { ok: true, notified };
      }),
  );

  /** Optional reviewer step (DOC-01): someone other than the uploader approves before publishing. */
  r.post("/documents/:id/approve", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "document:publish", async (tx, p, audit) => {
      const [d] = await tx<
        { uploaded_by: string | null }[]
      >`SELECT uploaded_by FROM documents WHERE id = ${req.params.id} FOR UPDATE`;
      if (!d) throw notFound();
      if (d.uploaded_by === p.userId) throw conflict("The uploader can't approve their own document");
      await tx`UPDATE documents SET review_status = 'approved' WHERE id = ${req.params.id}`;
      await audit({
        action: "update",
        objectType: "document",
        objectId: req.params.id,
        diffs: { review_status: "approved" },
      });
      return { ok: true };
    }),
  );

  r.get(
    "/documents",
    {
      schema: {
        querystring: z.object({
          scope: scopeSchema.optional(),
          scopeId: z.uuid().optional(),
          category: categorySchema.optional(),
          taxYear: z.coerce.number().int().optional(),
        }),
      },
    },
    async (req) =>
      read(req, "document:read", async (tx, p) => {
        const q = req.query;
        const rows = await tx<DocRow[]>`
          SELECT * FROM documents WHERE storage_key <> ''
            ${q.scope ? tx`AND scope = ${q.scope}` : tx``}
            ${q.scopeId ? tx`AND scope_id = ${q.scopeId}` : tx``}
            ${q.category ? tx`AND category = ${q.category}` : tx``}
            ${q.taxYear ? tx`AND tax_year = ${q.taxYear}` : tx``}
          ORDER BY created_at DESC LIMIT 500`;
        return {
          items: rows
            .filter((d) => canSeeDocCategory(p, d.category) && (!d.fund_id || canAccessFund(p, d.fund_id)))
            .map(docOut),
        };
      }),
  );

  /** Every download is audited and served through a short-lived signed URL (DOC-01 AC/Sec). */
  r.post("/documents/:id/download", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "document:read", async (tx, p, audit) => {
      const [d] = await tx<DocRow[]>`SELECT * FROM documents WHERE id = ${req.params.id}`;
      if (!d || !canSeeDocCategory(p, d.category) || (d.fund_id && !canAccessFund(p, d.fund_id)))
        throw notFound();
      if (d.scan_status !== "clean") throw conflict("This file hasn't passed scanning");
      await audit({
        action: "read_sensitive",
        objectType: "document",
        objectId: d.id,
        diffs: { download: true },
      });
      return { url: await store.presignGet(d.storage_key, `${d.title}.pdf`), expiresInSeconds: 300 };
    }),
  );

  // ---------------- LP: vault and tax center ----------------
  r.get(
    "/lp/documents",
    {
      schema: {
        querystring: z.object({
          category: categorySchema.optional(),
          taxYear: z.coerce.number().int().optional(),
        }),
      },
    },
    async (req) =>
      read(req, "lp:portal", async (tx, p) => {
        const entityIds = await lpEntityIds(tx, p);
        const rows = await tx<DocRow[]>`
          SELECT * FROM documents WHERE published_at IS NOT NULL AND superseded_by IS NULL AND scan_status = 'clean'
            ${req.query.category ? tx`AND category = ${req.query.category}` : tx``}
            ${req.query.taxYear ? tx`AND tax_year = ${req.query.taxYear}` : tx``}
          ORDER BY published_at DESC LIMIT 1000`;
        const visible: DocRow[] = [];
        for (const d of rows) if (await lpCanSee(tx, p, d, entityIds)) visible.push(d);
        // Tax Center: tax forms grouped by year (DOC-02 Mobile).
        const taxCenter: Record<string, ReturnType<typeof docOut>[]> = {};
        for (const d of visible.filter((x) => x.category === "k1" && x.tax_year))
          (taxCenter[String(d.tax_year)] ??= []).push(docOut(d));
        return { items: visible.map(docOut), taxCenter };
      }),
  );

  r.post("/lp/documents/:id/download", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "lp:portal", async (tx, p, audit) => {
      const [d] = await tx<DocRow[]>`SELECT * FROM documents WHERE id = ${req.params.id}`;
      if (!d || !(await lpCanSee(tx, p, d, await lpEntityIds(tx, p)))) throw notFound();
      await audit({
        action: "read_sensitive",
        objectType: "document",
        objectId: d.id,
        diffs: { download: true, by: "lp" },
      });
      return { url: await store.presignGet(d.storage_key, `${d.title}.pdf`), expiresInSeconds: 300 };
    }),
  );

  // ---------------- K-1 bulk upload (DOC-02) ----------------
  r.post(
    "/k1-batches",
    {
      schema: {
        body: z.object({
          fundId: z.uuid(),
          taxYear: z.number().int().min(1990).max(2100),
          formType: z.enum(["k1", "1099", "t5013"]).default("k1"),
        }),
      },
    },
    async (req, reply) => {
      const out = await mutate(req, "document:write", async (tx, p, audit) => {
        if (!canAccessFund(p, req.body.fundId)) throw notFound();
        const [f] = await tx`SELECT id FROM funds WHERE id = ${req.body.fundId}`;
        if (!f) throw notFound();
        const [b] = await tx<{ id: string }[]>`
          INSERT INTO k1_batches (organization_id, fund_id, tax_year, form_type, storage_key, created_by)
          VALUES (${p.organizationId}, ${req.body.fundId}, ${req.body.taxYear}, ${req.body.formType}, '', ${p.userId}) RETURNING id`;
        const key = `org/${p.organizationId}/k1/${b!.id}/upload.zip`;
        await tx`UPDATE k1_batches SET storage_key = ${key} WHERE id = ${b!.id}`;
        await audit({ action: "create", objectType: "k1_batch", objectId: b!.id, diffs: req.body });
        return {
          batchId: b!.id,
          uploadUrl: await store.presignPut(key, "application/zip"),
          expiresInSeconds: 300,
        };
      });
      return reply.status(201).send(out);
    },
  );

  /** Queue processing. The worker calls processK1Batch; small batches can run inline with ?inline=true. */
  r.post(
    "/k1-batches/:id/process",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        querystring: z.object({ inline: z.coerce.boolean().default(false) }),
      },
    },
    async (req) => {
      const out = await mutate(req, "document:write", async (tx, _p, audit) => {
        const [b] = await tx<
          { status: string }[]
        >`SELECT status FROM k1_batches WHERE id = ${req.params.id} FOR UPDATE`;
        if (!b) throw notFound();
        if (b.status !== "awaiting_upload") throw conflict("This batch was already processed");
        await tx`UPDATE k1_batches SET status = 'queued' WHERE id = ${req.params.id}`;
        await audit({
          action: "state_change",
          objectType: "k1_batch",
          objectId: req.params.id,
          diffs: { status: "queued" },
        });
        return { status: "queued" };
      });
      if (req.query.inline) {
        await processK1Batch(
          { sql: app.sql, store, cipher: app.config.cipher, scanner },
          req.principal!.organizationId,
          req.params.id,
        );
        return { status: "review" };
      }
      return out;
    },
  );

  r.get("/k1-batches", { schema: { querystring: z.object({ fundId: z.uuid().optional() }) } }, async (req) =>
    read(req, "document:read", async (tx, p) => {
      const rows = await tx<
        {
          id: string;
          fund_id: string;
          fund_name: string;
          tax_year: number;
          form_type: string;
          status: string;
          progress_done: number;
          progress_total: number;
          created_at: Date;
        }[]
      >`
        SELECT b.id, b.fund_id, f.name AS fund_name, b.tax_year, b.form_type, b.status, b.progress_done, b.progress_total, b.created_at
        FROM k1_batches b JOIN funds f ON f.id = b.fund_id
        WHERE true ${req.query.fundId ? tx`AND b.fund_id = ${req.query.fundId}` : tx``}
        ORDER BY b.created_at DESC LIMIT 100`;
      return {
        items: rows
          .filter((b) => canAccessFund(p, b.fund_id))
          .map((b) => ({
            id: b.id,
            fundId: b.fund_id,
            fundName: b.fund_name,
            taxYear: b.tax_year,
            formType: b.form_type,
            status: b.status,
            progressDone: b.progress_done,
            progressTotal: b.progress_total,
            createdAt: b.created_at,
          })),
      };
    }),
  );

  r.get("/k1-batches/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "document:read", async (tx) => {
      const [b] =
        await tx`SELECT id, fund_id, tax_year, form_type, status, progress_done, progress_total, error, created_at FROM k1_batches WHERE id = ${req.params.id}`;
      if (!b) throw notFound();
      const items = await tx`
        SELECT i.id, i.filename, i.match_status, i.entity_id, e.legal_name, i.candidates_json AS candidates, i.document_id
        FROM k1_batch_items i LEFT JOIN investing_entities e ON e.id = i.entity_id WHERE i.batch_id = ${b.id} ORDER BY i.filename`;
      // Name each candidate so reviewers can choose without looking IDs up.
      const ids = [
        ...new Set(items.flatMap((i) => (i.candidates as { entityId: string }[]).map((c) => c.entityId))),
      ];
      const names = new Map(
        (
          await tx<
            { id: string; legal_name: string }[]
          >`SELECT id, legal_name FROM investing_entities WHERE id = ANY(${ids}::uuid[])`
        ).map((e) => [e.id, e.legal_name]),
      );
      for (const i of items) {
        i.candidates = (i.candidates as { entityId: string }[]).map((c) => ({
          ...c,
          legalName: names.get(c.entityId) ?? null,
        }));
      }
      const group = (s: string[]) => items.filter((i) => s.includes(i.match_status as string));
      return {
        batch: camelRow(b),
        matched: camelRows(group(["matched", "resolved"])),
        ambiguous: camelRows(group(["ambiguous"])),
        unmatched: camelRows(group(["unmatched"])),
        skipped: camelRows(group(["skipped", "rejected"])),
      };
    }),
  );

  r.post(
    "/k1-batches/:id/items/:itemId/resolve",
    {
      schema: {
        params: z.object({ id: z.uuid(), itemId: z.uuid() }),
        body: z.object({ entityId: z.uuid().nullable() }),
      },
    },
    async (req) =>
      mutate(req, "document:write", async (tx, p, audit) => {
        const [item] = await tx<
          { match_status: string }[]
        >`SELECT match_status FROM k1_batch_items WHERE id = ${req.params.itemId} AND batch_id = ${req.params.id} FOR UPDATE`;
        if (!item) throw notFound();
        if (item.match_status === "rejected") throw conflict("This file failed the malware scan");
        if (req.body.entityId) {
          const [e] = await tx`SELECT 1 FROM investing_entities WHERE id = ${req.body.entityId}`;
          if (!e) throw notFound();
        }
        const status = req.body.entityId ? "resolved" : "skipped";
        await tx`UPDATE k1_batch_items SET entity_id = ${req.body.entityId}, match_status = ${status}, resolved_by = ${p.userId} WHERE id = ${req.params.itemId}`;
        await audit({
          action: "update",
          objectType: "k1_batch_item",
          objectId: req.params.itemId,
          diffs: { match_status: { from: item.match_status, to: status }, entity_id: req.body.entityId },
        });
        return { ok: true };
      }),
  );

  /** Publish matched and resolved K-1s. A corrected K-1 supersedes the prior one and notifies the LP. */
  r.post("/k1-batches/:id/publish", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "document:publish", async (tx, p, audit) => {
      const [b] = await tx<
        { id: string; fund_id: string; tax_year: number; form_type: string; status: string }[]
      >`
        SELECT id, fund_id, tax_year, form_type, status FROM k1_batches WHERE id = ${req.params.id} FOR UPDATE`;
      if (!b) throw notFound();
      if (b.status !== "review") throw conflict("Process the batch before publishing");
      const items = await tx<
        {
          id: string;
          filename: string;
          storage_key: string;
          sha256: Buffer;
          size_bytes: bigint;
          entity_id: string;
        }[]
      >`
        SELECT id, filename, storage_key, sha256, size_bytes, entity_id FROM k1_batch_items
        WHERE batch_id = ${b.id} AND match_status IN ('matched', 'resolved') AND document_id IS NULL`;
      let superseded = 0;
      for (const it of items) {
        const [doc] = await tx<{ id: string }[]>`
          INSERT INTO documents (organization_id, scope, scope_id, category, title, tax_year, storage_key, size_bytes, sha256, scan_status,
                                 published_at, uploaded_by, fund_id)
          VALUES (${p.organizationId}, 'entity', ${it.entity_id}, 'k1', ${`${b.tax_year} ${b.form_type.toUpperCase()}`}, ${b.tax_year},
                  ${it.storage_key}, ${it.size_bytes.toString()}, ${it.sha256}, 'clean', now(), ${p.userId}, ${b.fund_id})
          RETURNING id`;
        const prior = await tx`
          UPDATE documents SET superseded_by = ${doc!.id}
          WHERE category = 'k1' AND scope = 'entity' AND scope_id = ${it.entity_id} AND tax_year = ${b.tax_year} AND fund_id = ${b.fund_id}
            AND id <> ${doc!.id} AND superseded_by IS NULL AND published_at IS NOT NULL
          RETURNING id`;
        superseded += prior.length;
        await tx`UPDATE k1_batch_items SET document_id = ${doc!.id} WHERE id = ${it.id}`;
        await notifyEntityOwners(
          tx,
          p.organizationId,
          doc!.id,
          [it.entity_id],
          prior.length ? "tax_document_corrected" : "tax_document_available",
        );
      }
      await tx`UPDATE k1_batches SET status = 'published' WHERE id = ${b.id}`;
      await audit({
        action: "state_change",
        objectType: "k1_batch",
        objectId: b.id,
        diffs: { published: items.length, superseded },
      });
      return { published: items.length, superseded };
    }),
  );
}

/**
 * Unzip, store and match each PDF. Runs in the worker (or inline for tests). Extracted text lives
 * only in memory for the duration of matching (DOC-02 Sec).
 */
export async function processK1Batch(
  deps: { sql: Sql; store: ObjectStore; cipher: FieldCipher; scanner?: MalwareScanner },
  orgId: string,
  batchId: string,
): Promise<void> {
  const { sql, store, cipher } = deps;
  const scanner = deps.scanner ?? new PdfOnlyScanner();
  const ctx = { orgId, userId: null };
  const batch = await withTenant(sql, ctx, async (tx) => {
    const [b] = await tx<{ id: string; storage_key: string; status: string }[]>`
      UPDATE k1_batches SET status = 'processing' WHERE id = ${batchId} AND status = 'queued' RETURNING id, storage_key, status`;
    return b;
  });
  if (!batch) return; // already processed or not queued (idempotent)
  try {
    const zip = await store.get(batch.storage_key);
    const files = Object.entries(
      unzipSync(zip, { filter: (f) => /\.pdf$/i.test(f.name) && !f.name.startsWith("__MACOSX/") }),
    );
    if (files.length > MAX_ZIP_FILES) throw new Error(`Too many files (${files.length} > ${MAX_ZIP_FILES})`);
    const entities = await withTenant(
      sql,
      ctx,
      (tx) =>
        tx<{ id: string; legal_name: string; tax_id_hmac: Buffer | null; tax_id_last4: string | null }[]>`
        SELECT id, legal_name, tax_id_hmac, tax_id_last4 FROM investing_entities`,
    );
    const matchEntities = entities.map((e) => ({
      id: e.id,
      legalName: e.legal_name,
      taxIdHmac: e.tax_id_hmac,
      taxIdLast4: e.tax_id_last4,
    }));
    await withTenant(
      sql,
      ctx,
      (tx) => tx`UPDATE k1_batches SET progress_total = ${files.length} WHERE id = ${batchId}`,
    );
    let done = 0;
    for (const [path, body] of files) {
      const filename = path.split("/").pop()!;
      const sha = createHash("sha256").update(body).digest();
      const key = `org/${orgId}/k1/${batchId}/${sha.toString("hex")}.pdf`;
      // Files that fail the scan are never stored, matched or published; the item records the rejection.
      const scan = await scanner.scan(body);
      if (scan !== "clean") {
        await withTenant(
          sql,
          ctx,
          (tx) =>
            tx`INSERT INTO k1_batch_items (organization_id, batch_id, filename, storage_key, sha256, size_bytes, match_status)
               VALUES (${orgId}, ${batchId}, ${filename}, ${"not-stored"}, ${sha}, ${body.length}, 'rejected')`,
        );
        done++;
        continue;
      }
      await store.put(key, body, "application/pdf");
      let text = "";
      try {
        text = (await extractText(new Uint8Array(body), { mergePages: true })).text;
      } catch {
        text = ""; // unreadable PDF: falls through to filename matching and review
      }
      const result = matchK1({ name: filename, text }, matchEntities, (t) => cipher.blindIndex(t, orgId));
      text = "";
      await withTenant(
        sql,
        ctx,
        (tx) =>
          tx`INSERT INTO k1_batch_items (organization_id, batch_id, filename, storage_key, sha256, size_bytes, match_status, entity_id, candidates_json)
           VALUES (${orgId}, ${batchId}, ${filename}, ${key}, ${sha}, ${body.length}, ${result.status}, ${result.entityId},
                   ${tx.json(result.candidates as never)})`,
      );
      done++;
      if (done % 25 === 0 || done === files.length) {
        await withTenant(
          sql,
          ctx,
          (tx) => tx`UPDATE k1_batches SET progress_done = ${done} WHERE id = ${batchId}`,
        );
      }
    }
    await withTenant(sql, ctx, async (tx) => {
      const counts = one(
        await tx<{ matched: number; review: number }[]>`
        SELECT count(*) FILTER (WHERE match_status = 'matched')::int AS matched, count(*) FILTER (WHERE match_status <> 'matched')::int AS review
        FROM k1_batch_items WHERE batch_id = ${batchId}`,
      );
      await tx`UPDATE k1_batches SET status = 'review', progress_done = ${files.length} WHERE id = ${batchId}`;
      await writeAudit(
        tx,
        { organizationId: orgId, actorUserId: null, ip: null, userAgent: "worker" },
        {
          action: "state_change",
          objectType: "k1_batch",
          objectId: batchId,
          diffs: { status: "review", files: files.length, ...counts },
        },
      );
    });
  } catch (e) {
    await withTenant(
      sql,
      ctx,
      (tx) =>
        tx`UPDATE k1_batches SET status = 'failed', error = ${(e as Error).message.slice(0, 500)} WHERE id = ${batchId}`,
    );
    throw e;
  }
}
