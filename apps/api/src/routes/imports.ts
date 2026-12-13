// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Tx } from "@os/db";
import { parseDollars } from "@os/finance";
import { HttpError, badRequest, mutate, notFound, read } from "../lib/context";
import { parseCsv, toRecords } from "../lib/csv";
import { isValidTaxId, last4 } from "../crypto/fieldEncryption";
import { unitsFor } from "../domain/subscription";
import type { Principal } from "../policy/policy";
import { camelRows } from "../lib/case";

/**
 * DATA-01 CSV import. Every import can be dry-run first; a commit is all-or-nothing (any row error
 * aborts it), idempotent on (kind, file hash), and can be rolled back as a batch.
 */

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;

const CONTACT_FIELDS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "tags",
  "status",
  "source",
  "relationship_started_at",
  "relationship_notes",
] as const;
const POSITION_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "entity_name",
  "entity_type",
  "tax_id",
  "fund",
  "class",
  "commitment",
  "contributed",
  "effective_date",
] as const;
/**
 * Historical activity against positions that already exist (import positions first). Type
 * `gp_promote` records promote the GP was paid before the platform; it needs only fund, date and
 * amount, and feeds the catch-up of later distributions.
 */
const LEDGER_FIELDS = [
  "email",
  "entity_name",
  "tax_id",
  "fund",
  "class",
  "type",
  "date",
  "amount",
  "method",
  "memo",
] as const;
const LEDGER_TYPES = ["contribution", "return_of_capital", "pref_paid", "profit", "gp_promote"];
const REQUIRED: Record<Kind, readonly string[]> = {
  contacts: ["first_name", "last_name"],
  ledger: ["fund", "type", "date", "amount"],
  positions: [
    "email",
    "first_name",
    "last_name",
    "entity_name",
    "fund",
    "class",
    "commitment",
    "effective_date",
  ],
};
const ENTITY_TYPES = ["individual", "joint", "llc", "lp", "corporation", "trust", "ira", "sdira", "other"];
const STATUSES = ["lead", "prospect", "investor", "inactive"];
type Kind = "contacts" | "positions" | "ledger";

interface RowError {
  row: number; // 1-based data row (header is row 0)
  field: string | null;
  message: string;
}

/** Fields an import may change on a contact that already exists. Email is the match key. */
const UPDATABLE = [
  "first_name",
  "last_name",
  "phone",
  "tags",
  "status",
  "source",
  "relationship_started_at",
  "relationship_notes",
] as const;
type Updatable = (typeof UPDATABLE)[number];
type FieldValue = string | string[] | null;
/** At most this many per-contact change previews are returned; the count stays exact. */
const MAX_CHANGE_PREVIEWS = 500;

interface ContactChange {
  row: number;
  email: string;
  fields: Partial<Record<Updatable, { from: FieldValue; to: FieldValue }>>;
}

interface Plan {
  rows: number;
  create: { contacts: number; entities: number; positions: number; ledger: number; gpPromote: number };
  existing: { contacts: number; entities: number };
  update: { contacts: number };
  changes: ContactChange[];
  errors: RowError[];
  warnings: string[];
}

const parseTags = (s: string | undefined) =>
  (s ?? "")
    .split(/[;|]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 50);

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isEmail = (s: string) => z.email().safeParse(s).success;
const hasHtml = (s: string) => /[<>]/.test(s);

/**
 * Validate and (unless dryRun) apply. Runs inside the request transaction, so a thrown error rolls
 * back everything written so far.
 */
async function runImport(
  tx: Tx,
  p: Principal,
  cipher: FastifyInstance["config"]["cipher"],
  kind: Kind,
  records: Record<string, string>[],
  batchId: string | null,
  updateExisting = false,
): Promise<Plan> {
  const plan: Plan = {
    rows: records.length,
    create: { contacts: 0, entities: 0, positions: 0, ledger: 0, gpPromote: 0 },
    existing: { contacts: 0, entities: 0 },
    update: { contacts: 0 },
    changes: [],
    errors: [],
    warnings: [],
  };
  const err = (row: number, field: string | null, message: string) =>
    plan.errors.push({ row, field, message });
  const org = p.organizationId;

  // Caches so repeated rows in one file resolve to the same new contact/entity.
  const contactByEmail = new Map<string, string | "new">();
  const entityByKey = new Map<string, string | "new">();
  const funds = new Map(
    (await tx<{ id: string; name: string }[]>`SELECT id, name FROM funds`).map((f) => [
      f.name.toLowerCase(),
      f.id,
    ]),
  );
  const classes = await tx<
    { id: string; fund_id: string; name: string; unit_price_cents: bigint }[]
  >`SELECT id, fund_id, name, unit_price_cents FROM equity_classes`;

  async function resolveContact(row: number, r: Record<string, string>): Promise<string | "new" | null> {
    const email = r.email?.toLowerCase() ?? "";
    if (email && contactByEmail.has(email)) return contactByEmail.get(email)!;
    if (email) {
      const [c] = await tx<
        { id: string }[]
      >`SELECT id FROM contacts WHERE email_normalized = ${email} ORDER BY created_at LIMIT 1`;
      if (c) {
        plan.existing.contacts++;
        contactByEmail.set(email, c.id);
        if (updateExisting) await updateContact(row, r, c.id);
        return c.id;
      }
    }
    plan.create.contacts++;
    if (!batchId) {
      if (email) contactByEmail.set(email, "new");
      return "new";
    }
    const tags = parseTags(r.tags);
    const [c] = await tx<{ id: string }[]>`
      INSERT INTO contacts (organization_id, first_name, last_name, email, phone, tags, status, source, relationship_started_at,
                            relationship_notes, owner_user_id, import_batch_id)
      VALUES (${org}, ${r.first_name!}, ${r.last_name!}, ${r.email || null}, ${r.phone || null}, ${tags},
              ${r.status || (kind === "positions" ? "investor" : "lead")}, ${r.source || "csv_import"}, ${r.relationship_started_at || null},
              ${r.relationship_notes || null}, ${p.userId}, ${batchId})
      RETURNING id`;
    if (email) contactByEmail.set(email, c!.id);
    void row;
    return c!.id;
  }

  /**
   * Fill in or change an existing contact's fields from the row. Blank cells never clear a value,
   * and tags are added to the contact's tags rather than replacing them.
   */
  async function updateContact(row: number, r: Record<string, string>, id: string) {
    const [cur] = await tx<Record<Updatable, FieldValue>[]>`
      SELECT first_name, last_name, phone, tags, status::text AS status, source,
             to_char(relationship_started_at, 'YYYY-MM-DD') AS relationship_started_at, relationship_notes
      FROM contacts WHERE id = ${id}`;
    const fields: ContactChange["fields"] = {};
    for (const f of UPDATABLE) {
      const raw = r[f]?.trim();
      if (!raw) continue;
      const from = cur![f];
      if (f === "tags") {
        const have = (from as string[]) ?? [];
        const add = parseTags(raw).filter((t) => !have.includes(t));
        if (add.length) fields.tags = { from: have, to: [...have, ...add].slice(0, 50) };
        continue;
      }
      const to = f === "status" ? raw.toLowerCase() : raw;
      if (to !== from) fields[f] = { from, to };
    }
    if (!Object.keys(fields).length) return;
    plan.update.contacts++;
    if (plan.changes.length < MAX_CHANGE_PREVIEWS) plan.changes.push({ row, email: r.email!, fields });
    if (!batchId) return;
    const to = <F extends Updatable>(f: F) => (fields[f]?.to ?? null) as FieldValue;
    await tx`
      UPDATE contacts SET
        first_name = coalesce(${to("first_name")}, first_name),
        last_name = coalesce(${to("last_name")}, last_name),
        phone = coalesce(${to("phone")}, phone),
        tags = coalesce(${to("tags") as string[] | null}::text[], tags),
        status = coalesce(${to("status")}::contact_status, status),
        source = coalesce(${to("source")}, source),
        relationship_started_at = coalesce(${to("relationship_started_at")}::date, relationship_started_at),
        relationship_notes = coalesce(${to("relationship_notes")}, relationship_notes),
        updated_at = now()
      WHERE id = ${id}`;
    const previous = Object.fromEntries(Object.entries(fields).map(([f, v]) => [f, v.from]));
    const applied = Object.fromEntries(Object.entries(fields).map(([f, v]) => [f, v.to]));
    await tx`INSERT INTO import_contact_updates (organization_id, import_batch_id, contact_id, previous, applied)
             VALUES (${org}, ${batchId}, ${id}, ${tx.json(previous as never)}, ${tx.json(applied as never)})`;
  }

  for (const [i, r] of records.entries()) {
    const row = i + 1;
    const before = plan.errors.length;
    for (const f of REQUIRED[kind]) if (!r[f]) err(row, f, "Required");
    for (const [f, v] of Object.entries(r)) if (v && hasHtml(v)) err(row, f, "HTML isn't allowed");
    if (r.email && !isEmail(r.email)) err(row, "email", "Invalid email");
    if (r.status && !STATUSES.includes(r.status.toLowerCase()))
      err(row, "status", `Must be one of ${STATUSES.join(", ")}`);
    if (r.relationship_started_at && !isDate(r.relationship_started_at))
      err(row, "relationship_started_at", "Use YYYY-MM-DD");

    if (kind === "contacts") {
      if (plan.errors.length > before) continue;
      const email = r.email?.toLowerCase();
      if (email && contactByEmail.has(email)) {
        plan.warnings.push(`Row ${row}: duplicate email in file (${r.email}); skipped`);
        continue;
      }
      if (r.status) r.status = r.status.toLowerCase();
      await resolveContact(row, r);
      continue;
    }

    if (kind === "ledger") {
      const ltype = (r.type ?? "").toLowerCase();
      if (r.type && !LEDGER_TYPES.includes(ltype))
        err(row, "type", `Must be one of ${LEDGER_TYPES.join(", ")}`);
      if (r.date && !isDate(r.date)) err(row, "date", "Use YYYY-MM-DD");
      if (ltype === "gp_promote") {
        let promote = 0n;
        try {
          promote = r.amount ? parseDollars(r.amount) : 0n;
          if (promote <= 0n) err(row, "amount", "Must be positive");
        } catch {
          err(row, "amount", "Invalid amount");
        }
        const pFund = r.fund ? funds.get(r.fund.toLowerCase()) : undefined;
        if (r.fund && !pFund) err(row, "fund", `No fund named "${r.fund}"`);
        if (plan.errors.length > before || !pFund) continue;
        plan.create.gpPromote++;
        if (batchId)
          await tx`INSERT INTO gp_promote_history (organization_id, fund_id, effective_date, amount_cents, memo, import_batch_id, created_by)
                   VALUES (${org}, ${pFund}, ${r.date!}, ${promote.toString()}, ${r.memo || "Imported history"}, ${batchId}, ${p.userId})`;
        continue;
      }
      if (!r.class) err(row, "class", "Required");
      if (!r.tax_id && !(r.email && r.entity_name))
        err(row, "tax_id", "Give tax_id, or email and entity_name, to identify the investor");
      if (r.tax_id && !isValidTaxId(r.tax_id)) err(row, "tax_id", "Invalid SSN/EIN");
      let amount = 0n;
      try {
        amount = r.amount ? parseDollars(r.amount) : 0n;
        if (amount <= 0n) err(row, "amount", "Must be positive");
      } catch {
        err(row, "amount", "Invalid amount");
      }
      const lFund = r.fund ? funds.get(r.fund.toLowerCase()) : undefined;
      if (r.fund && !lFund) err(row, "fund", `No fund named "${r.fund}"`);
      const lCls = lFund
        ? classes.find((c) => c.fund_id === lFund && c.name.toLowerCase() === (r.class ?? "").toLowerCase())
        : undefined;
      if (lFund && r.class && !lCls) err(row, "class", `No class "${r.class}" in ${r.fund}`);
      if (plan.errors.length > before || !lCls) continue;
      const positions = r.tax_id
        ? await tx<{ id: string; commitment_cents: bigint }[]>`
            SELECT p.id, p.commitment_cents FROM positions p JOIN investing_entities e ON e.id = p.entity_id
            WHERE e.tax_id_hmac = ${cipher.blindIndex(r.tax_id, org)} AND p.class_id = ${lCls.id} ORDER BY p.effective_date, p.id`
        : await tx<{ id: string; commitment_cents: bigint }[]>`
            SELECT DISTINCT p.id, p.commitment_cents, p.effective_date FROM positions p
            JOIN investing_entities e ON e.id = p.entity_id JOIN contact_entity_roles cr ON cr.entity_id = e.id
            JOIN contacts c ON c.id = cr.contact_id
            WHERE c.email_normalized = ${r.email!.toLowerCase()} AND lower(e.legal_name) = ${r.entity_name!.toLowerCase()}
              AND p.class_id = ${lCls.id} ORDER BY p.effective_date, p.id`;
      if (positions.length === 0) {
        err(row, null, "No matching position (import positions first)");
        continue;
      }
      if (positions.length > 1)
        plan.warnings.push(
          `Row ${row}: investor has ${positions.length} positions in this class; used the earliest`,
        );
      plan.create.ledger++;
      if (batchId) {
        const posId = positions[0]!.id;
        await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, method, source_type,
                                                      source_id, import_batch_id, memo, created_by)
                 VALUES (${org}, ${posId}, ${ltype}, ${r.date!}, ${amount.toString()}, ${r.method || null}, 'import', ${batchId}, ${batchId},
                         ${r.memo || "Imported history"}, ${p.userId})`;
        if (ltype === "contribution") {
          await tx`UPDATE positions SET contributed_cents = contributed_cents + ${amount.toString()},
                   unfunded_cents = greatest(unfunded_cents - ${amount.toString()}, 0) WHERE id = ${posId}`;
        }
      }
      continue;
    }

    // positions
    const type = (r.entity_type || "individual").toLowerCase();
    if (!ENTITY_TYPES.includes(type)) err(row, "entity_type", `Must be one of ${ENTITY_TYPES.join(", ")}`);
    if (r.tax_id && !isValidTaxId(r.tax_id)) err(row, "tax_id", "Invalid SSN/EIN");
    if (r.effective_date && !isDate(r.effective_date)) err(row, "effective_date", "Use YYYY-MM-DD");
    const fundId = r.fund ? funds.get(r.fund.toLowerCase()) : undefined;
    if (r.fund && !fundId) err(row, "fund", `No fund named "${r.fund}"`);
    const cls = fundId
      ? classes.find((c) => c.fund_id === fundId && c.name.toLowerCase() === (r.class ?? "").toLowerCase())
      : undefined;
    if (fundId && r.class && !cls) err(row, "class", `No class "${r.class}" in ${r.fund}`);
    let commitment = 0n;
    let contributed = 0n;
    try {
      commitment = r.commitment ? parseDollars(r.commitment) : 0n;
      if (commitment <= 0n) err(row, "commitment", "Must be positive");
    } catch {
      err(row, "commitment", "Invalid amount");
    }
    try {
      contributed = r.contributed ? parseDollars(r.contributed) : 0n;
      if (contributed < 0n) err(row, "contributed", "Can't be negative");
    } catch {
      err(row, "contributed", "Invalid amount");
    }
    if (contributed > commitment) err(row, "contributed", "Exceeds the commitment");
    if (plan.errors.length > before || !cls) continue;

    const contactId = await resolveContact(row, r);

    // Entity: same tax ID (blind index) wins; otherwise same legal name under the same contact.
    const hmac = r.tax_id ? cipher.blindIndex(r.tax_id, org) : null;
    const key = hmac
      ? `tin:${hmac.toString("hex")}`
      : `name:${r.email!.toLowerCase()}:${r.entity_name!.toLowerCase()}`;
    let entityId = entityByKey.get(key);
    if (!entityId) {
      const [existing] = hmac
        ? await tx<{ id: string }[]>`SELECT id FROM investing_entities WHERE tax_id_hmac = ${hmac} LIMIT 1`
        : contactId !== "new" && contactId
          ? await tx<{ id: string }[]>`
              SELECT e.id FROM investing_entities e JOIN contact_entity_roles r ON r.entity_id = e.id
              WHERE r.contact_id = ${contactId} AND lower(e.legal_name) = ${r.entity_name!.toLowerCase()} LIMIT 1`
          : [];
      if (existing) {
        plan.existing.entities++;
        entityId = existing.id;
      } else {
        plan.create.entities++;
        entityId = "new";
        if (batchId) {
          const [e] = await tx<{ id: string }[]>`
            INSERT INTO investing_entities (organization_id, type, legal_name, tax_id_enc, tax_id_last4, tax_id_hmac, import_batch_id)
            VALUES (${org}, ${type}, ${r.entity_name!}, ${r.tax_id ? await cipher.encrypt(r.tax_id, org) : null},
                    ${r.tax_id ? last4(r.tax_id) : null}, ${hmac}, ${batchId})
            RETURNING id`;
          entityId = e!.id;
          await tx`INSERT INTO contact_entity_roles (organization_id, contact_id, entity_id, role, import_batch_id)
                   VALUES (${org}, ${contactId}, ${entityId}, 'owner', ${batchId})`;
        }
      }
      entityByKey.set(key, entityId);
    }

    plan.create.positions++;
    if (batchId) {
      const units = unitsFor(commitment, cls.unit_price_cents);
      const [pos] = await tx<{ id: string }[]>`
        INSERT INTO positions (organization_id, fund_id, class_id, entity_id, units, commitment_cents, contributed_cents, unfunded_cents,
                               effective_date, import_batch_id)
        VALUES (${org}, ${fundId!}, ${cls.id}, ${entityId}, ${units}, ${commitment.toString()}, ${contributed.toString()},
                ${(commitment - contributed).toString()}, ${r.effective_date!}, ${batchId})
        RETURNING id`;
      await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, units_delta, source_type,
                                                    source_id, import_batch_id, created_by)
               VALUES (${org}, ${pos!.id}, 'commitment', ${r.effective_date!}, ${commitment.toString()}, ${units}, 'import', ${batchId}, ${batchId}, ${p.userId})`;
      if (contributed > 0n) {
        await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents, source_type, source_id,
                                                      import_batch_id, memo, created_by)
                 VALUES (${org}, ${pos!.id}, 'contribution', ${r.effective_date!}, ${contributed.toString()}, 'import', ${batchId}, ${batchId},
                         'Opening balance from import', ${p.userId})`;
      }
    }
  }
  return plan;
}

export async function importRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const cipher = app.config.cipher;

  r.post(
    "/imports",
    {
      bodyLimit: MAX_CSV_BYTES + 64 * 1024,
      schema: {
        body: z.object({
          kind: z.enum(["contacts", "positions", "ledger"]),
          csv: z.string().min(1).max(MAX_CSV_BYTES),
          mapping: z.record(z.string(), z.string().max(100)).optional(),
          dryRun: z.boolean().default(true),
          /** Contacts only: change existing contacts (matched by email) to match the file. */
          updateExisting: z.boolean().default(false),
        }),
      },
    },
    async (req, reply) => {
      const { kind, csv, mapping, dryRun, updateExisting } = req.body;
      if (updateExisting && kind !== "contacts")
        throw badRequest("Updating existing records is only available for contact imports");
      let rows: string[][];
      try {
        rows = parseCsv(csv);
      } catch (e) {
        throw badRequest(`Couldn't parse the CSV: ${(e as Error).message}`);
      }
      if (rows.length - 1 > MAX_ROWS) throw badRequest(`Too many rows (max ${MAX_ROWS})`);
      const fields =
        kind === "contacts" ? CONTACT_FIELDS : kind === "ledger" ? LEDGER_FIELDS : POSITION_FIELDS;
      const { records, unknownHeaders, missing } = toRecords(rows, fields, mapping);
      const missingRequired = REQUIRED[kind].filter((f) => missing.includes(f));
      if (missingRequired.length) throw badRequest(`Missing required columns: ${missingRequired.join(", ")}`);
      // The option is part of the identity: the same file imported with updates is a different import.
      const sha = createHash("sha256")
        .update(updateExisting ? `update\0${csv}` : csv)
        .digest();

      const out = await mutate(req, "import:run", async (tx, p, audit) => {
        if (!dryRun) {
          const [prior] = await tx<{ id: string; summary_json: Plan }[]>`
            SELECT id, summary_json FROM import_batches
            WHERE kind = ${kind} AND file_sha256 = ${sha} AND dry_run = false AND rolled_back_at IS NULL`;
          if (prior) {
            await audit({
              action: "create",
              objectType: "import_batch",
              objectId: prior.id,
              diffs: { replay: true },
            });
            return { status: 200, body: { batchId: prior.id, alreadyImported: true, ...prior.summary_json } };
          }
        }
        const [batch] = await tx<{ id: string }[]>`
          INSERT INTO import_batches (organization_id, kind, file_sha256, dry_run, status, created_by)
          VALUES (${p.organizationId}, ${kind}, ${sha}, ${dryRun}, ${dryRun ? "dry_run" : "committing"}, ${p.userId}) RETURNING id`;
        // First pass always validates without writing; only an error-free file is applied.
        const plan = await runImport(tx, p, cipher, kind, records, null, updateExisting);
        if (unknownHeaders.length) plan.warnings.unshift(`Ignored columns: ${unknownHeaders.join(", ")}`);
        if (!dryRun && plan.errors.length === 0) {
          await runImport(tx, p, cipher, kind, records, batch!.id, updateExisting);
        }
        const status = dryRun ? "dry_run" : plan.errors.length ? "rejected" : "committed";
        await tx`UPDATE import_batches SET status = ${status}, summary_json = ${tx.json(plan as never)} WHERE id = ${batch!.id}`;
        await audit({
          action: "create",
          objectType: "import_batch",
          objectId: batch!.id,
          diffs: {
            kind,
            dry_run: dryRun,
            status,
            rows: plan.rows,
            create: plan.create,
            update: plan.update,
            errors: plan.errors.length,
          },
        });
        if (!dryRun && plan.errors.length) {
          // Not an exception: we want the rejected batch row and audit entry to persist.
          return { status: 422, body: { batchId: batch!.id, status, ...plan } };
        }
        return { status: dryRun ? 200 : 201, body: { batchId: batch!.id, status, ...plan } };
      });
      return reply.status(out.status).send(out.body);
    },
  );

  r.get("/imports", async (req) =>
    read(req, "import:run", async (tx) => ({
      items: camelRows(
        await tx`SELECT id, kind, dry_run, status, summary_json - 'changes' AS summary, rolled_back_at, created_at FROM import_batches
                      ORDER BY created_at DESC LIMIT 100`,
      ),
    })),
  );

  r.post("/imports/:id/rollback", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "import:run", async (tx, _p, audit) => {
      const [b] = await tx<{ id: string }[]>`SELECT id FROM import_batches WHERE id = ${req.params.id}`;
      if (!b) throw notFound();
      let counts: Record<string, number>;
      try {
        // Savepoint so a refused rollback doesn't abort the request transaction.
        counts = await tx.savepoint(async (sp) => {
          const [row] = await sp<
            { counts: Record<string, number> }[]
          >`SELECT os_rollback_import(${b.id}) AS counts`;
          return row!.counts;
        });
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "23503") {
          throw new HttpError(
            409,
            "import_in_use",
            "Records from this import are already used elsewhere (calls, payments, subscriptions), so it can't be rolled back",
          );
        }
        if (code === "P0002")
          throw new HttpError(409, "not_rollbackable", "This import was a dry run or is already rolled back");
        throw e;
      }
      await audit({
        action: "delete",
        objectType: "import_batch",
        objectId: b.id,
        diffs: { rolled_back: counts },
      });
      return { rolledBack: counts };
    }),
  );
}
