// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { isValidTaxId, last4, maskTaxId } from "../crypto/fieldEncryption";
import { badRequest, mutate, notFound, read } from "../lib/context";
import { diff } from "../lib/audit";
import { decodeCursor, page } from "../lib/pagination";
import { isFieldMasked } from "../policy/policy";

/** CRM-01: contacts and investing entities (including IRA/SDIRA). */

const contactStatus = z.enum(["lead", "prospect", "investor", "inactive"]);
const entityType = z.enum([
  "individual",
  "joint",
  "llc",
  "lp",
  "corporation",
  "trust",
  "ira",
  "sdira",
  "other",
]);
const noHtml = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !/[<>]/.test(s), "HTML is not allowed");

const contactInput = z.object({
  firstName: noHtml(100).min(1),
  lastName: noHtml(100).min(1),
  email: z.email().max(320).nullish(),
  phone: noHtml(50).nullish(),
  address: z.record(z.string(), noHtml(200)).optional(),
  tags: z.array(noHtml(50)).max(50).optional(),
  source: noHtml(100).nullish(),
  status: contactStatus.optional(),
  relationshipStartedAt: z.iso.date().nullish(),
  relationshipNotes: noHtml(2000).nullish(),
  isSophisticated: z.boolean().optional(),
});

interface ContactRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  address_json: Record<string, string>;
  tags: string[];
  source: string | null;
  status: string;
  relationship_started_at: string | null;
  relationship_notes: string | null;
  is_sophisticated: boolean;
  owner_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const contactOut = (c: ContactRow) => ({
  id: c.id,
  firstName: c.first_name,
  lastName: c.last_name,
  email: c.email,
  phone: c.phone,
  address: c.address_json,
  tags: c.tags,
  source: c.source,
  status: c.status,
  relationshipStartedAt: c.relationship_started_at,
  relationshipNotes: c.relationship_notes,
  isSophisticated: c.is_sophisticated,
  ownerUserId: c.owner_user_id,
  createdAt: c.created_at,
  updatedAt: c.updated_at,
});

function contactColumns(b: z.infer<typeof contactInput> | Partial<z.infer<typeof contactInput>>) {
  const cols: Record<string, unknown> = {};
  if (b.firstName !== undefined) cols.first_name = b.firstName;
  if (b.lastName !== undefined) cols.last_name = b.lastName;
  if (b.email !== undefined) cols.email = b.email;
  if (b.phone !== undefined) cols.phone = b.phone;
  if (b.address !== undefined) cols.address_json = b.address;
  if (b.tags !== undefined) cols.tags = b.tags;
  if (b.source !== undefined) cols.source = b.source;
  if (b.status !== undefined) cols.status = b.status;
  if (b.relationshipStartedAt !== undefined) cols.relationship_started_at = b.relationshipStartedAt;
  if (b.relationshipNotes !== undefined) cols.relationship_notes = b.relationshipNotes;
  if (b.isSophisticated !== undefined) cols.is_sophisticated = b.isSophisticated;
  return cols;
}

const entityInput = z
  .object({
    type: entityType,
    legalName: noHtml(300).min(1),
    taxId: z.string().max(20).optional(),
    contactId: z.uuid(),
    role: z.enum(["owner", "signer", "delegate"]).default("owner"),
    custodianName: noHtml(200).optional(),
    custodianTaxId: z.string().max(20).optional(),
    custodianAccountNumber: z.string().max(40).optional(),
    fboTitling: noHtml(300).optional(),
  })
  .superRefine((e, ctx) => {
    if (e.taxId && !isValidTaxId(e.taxId))
      ctx.addIssue({ code: "custom", path: ["taxId"], message: "Tax ID must be 9 digits" });
    if (e.type === "ira" || e.type === "sdira") {
      // CRM-01 AC: an SDIRA requires the custodian name and the custodian's tax ID.
      if (!e.custodianName)
        ctx.addIssue({ code: "custom", path: ["custodianName"], message: "Custodian name is required" });
      if (!e.custodianTaxId || !isValidTaxId(e.custodianTaxId))
        ctx.addIssue({ code: "custom", path: ["custodianTaxId"], message: "Custodian tax ID is required" });
    }
  });

interface EntityRow {
  id: string;
  type: string;
  legal_name: string;
  tax_id_last4: string | null;
  custodian_name: string | null;
  custodian_tax_id_last4: string | null;
  fbo_titling: string | null;
  accreditation_status: string;
  kyc_status: string;
  created_at: Date;
}

const entityOut = (e: EntityRow, masked: boolean) => ({
  id: e.id,
  type: e.type,
  legalName: e.legal_name,
  // Even unmasked principals get only last4 here; the full value requires an audited reveal.
  taxIdMasked: masked ? null : maskTaxId(e.tax_id_last4),
  custodianName: e.custodian_name,
  custodianTaxIdMasked: masked ? null : maskTaxId(e.custodian_tax_id_last4),
  fboTitling: e.fbo_titling,
  accreditationStatus: e.accreditation_status,
  kycStatus: e.kyc_status,
  createdAt: e.created_at,
});

/** "[Custodian] FBO [Investor] IRA #[acct]" titling used for retirement accounts. */
export function fboTitling(custodian: string, investor: string, account?: string): string {
  return `${custodian} FBO ${investor} IRA${account ? ` #${account}` : ""}`;
}

export async function crmRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const cipher = app.config.cipher;

  r.get(
    "/contacts",
    {
      schema: {
        querystring: z.object({
          cursor: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          q: z.string().max(100).optional(),
          status: contactStatus.optional(),
          tag: z.string().max(50).optional(),
        }),
      },
    },
    async (req) =>
      read(req, "contact:read", async (tx) => {
        const { limit, q, status, tag } = req.query;
        const cursor = decodeCursor(req.query.cursor);
        const like = q ? `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
        const rows = await tx<(ContactRow & { _ck: string })[]>`
          SELECT *, created_at::text AS _ck FROM contacts
          WHERE true
            ${cursor ? tx`AND (created_at, id) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : tx``}
            ${status ? tx`AND status = ${status}` : tx``}
            ${tag ? tx`AND ${tag} = ANY(tags)` : tx``}
            ${like ? tx`AND (first_name ILIKE ${like} OR last_name ILIKE ${like} OR email ILIKE ${like})` : tx``}
          ORDER BY created_at, id
          LIMIT ${limit + 1}`;
        const { items, nextCursor } = page(rows, limit);
        return { items: items.map(contactOut), nextCursor };
      }),
  );

  r.post("/contacts", { schema: { body: contactInput } }, async (req, reply) => {
    const result = await mutate(req, "contact:write", async (tx, p, audit) => {
      const cols = {
        ...contactColumns(req.body),
        organization_id: p.organizationId,
        owner_user_id: p.userId,
      };
      const [c] = await tx<ContactRow[]>`INSERT INTO contacts ${tx(cols)} RETURNING *`;
      // Duplicate detection on normalized email (CRM-01). A warning, not a block.
      const dupes = req.body.email
        ? await tx<
            { id: string }[]
          >`SELECT id FROM contacts WHERE email_normalized = lower(btrim(${req.body.email})) AND id <> ${c!.id}`
        : [];
      await audit({ action: "create", objectType: "contact", objectId: c!.id, diffs: cols });
      return { contact: contactOut(c!), possibleDuplicates: dupes.map((d) => d.id) };
    });
    return reply.status(201).send(result);
  });

  r.get("/contacts/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    read(req, "contact:read", async (tx, p) => {
      const [c] = await tx<ContactRow[]>`SELECT * FROM contacts WHERE id = ${req.params.id}`;
      if (!c) throw notFound();
      const entities = await tx<(EntityRow & { role: string })[]>`
        SELECT e.*, r.role FROM contact_entity_roles r JOIN investing_entities e ON e.id = r.entity_id
        WHERE r.contact_id = ${c.id} ORDER BY e.created_at`;
      const positions = await tx`
        SELECT p.id, p.fund_id, f.name AS fund_name, p.class_id, k.name AS class_name, p.entity_id,
               p.units::text, p.commitment_cents, p.contributed_cents, p.unfunded_cents, p.effective_date
        FROM positions p JOIN funds f ON f.id = p.fund_id JOIN equity_classes k ON k.id = p.class_id
        WHERE p.entity_id IN (SELECT entity_id FROM contact_entity_roles WHERE contact_id = ${c.id})
        ORDER BY p.effective_date`;
      const masked = isFieldMasked(p, "taxId");
      return {
        contact: contactOut(c),
        entities: entities.map((e) => ({ ...entityOut(e, masked), role: e.role })),
        positions: positions.filter(
          (pos) => !p.scopes.funds || p.scopes.funds.includes(pos.fund_id as string),
        ),
      };
    }),
  );

  r.patch(
    "/contacts/:id",
    { schema: { params: z.object({ id: z.uuid() }), body: contactInput.partial() } },
    async (req) =>
      mutate(req, "contact:write", async (tx, _p, audit) => {
        const [before] = await tx<
          ContactRow[]
        >`SELECT * FROM contacts WHERE id = ${req.params.id} FOR UPDATE`;
        if (!before) throw notFound();
        const cols = contactColumns(req.body);
        if (Object.keys(cols).length === 0) throw badRequest("Nothing to update");
        const [after] = await tx<
          ContactRow[]
        >`UPDATE contacts SET ${tx(cols)} WHERE id = ${req.params.id} RETURNING *`;
        await audit({
          action: "update",
          objectType: "contact",
          objectId: req.params.id,
          diffs: diff(before as never, cols),
        });
        return { contact: contactOut(after!) };
      }),
  );

  // ---- Investing entities ---------------------------------------------------------------------
  r.get(
    "/entities",
    {
      schema: {
        querystring: z.object({
          taxIdLast4: z
            .string()
            .regex(/^\d{4}$/)
            .optional(),
          taxId: z.string().max(20).optional(),
          cursor: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) =>
      read(req, "entity:read", async (tx, p) => {
        const cursor = decodeCursor(req.query.cursor);
        // Exact tax ID search uses the HMAC blind index; last-4 search uses the plain last4 column.
        // Neither decrypts anything (CRM-01 AC).
        const hmac = req.query.taxId ? cipher.blindIndex(req.query.taxId, p.organizationId) : null;
        const rows = await tx<(EntityRow & { _ck: string })[]>`
          SELECT *, created_at::text AS _ck FROM investing_entities WHERE true
            ${req.query.taxIdLast4 ? tx`AND tax_id_last4 = ${req.query.taxIdLast4}` : tx``}
            ${hmac ? tx`AND tax_id_hmac = ${hmac}` : tx``}
            ${cursor ? tx`AND (created_at, id) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : tx``}
          ORDER BY created_at, id LIMIT ${req.query.limit + 1}`;
        const { items, nextCursor } = page(rows, req.query.limit);
        return { items: items.map((e) => entityOut(e, isFieldMasked(p, "taxId"))), nextCursor };
      }),
  );

  r.post("/entities", { schema: { body: entityInput } }, async (req, reply) => {
    const b = req.body;
    const result = await mutate(req, "entity:write", async (tx, p, audit) => {
      const [contact] = await tx<ContactRow[]>`SELECT * FROM contacts WHERE id = ${b.contactId}`;
      if (!contact) throw notFound();
      const org = p.organizationId;
      const isIra = b.type === "ira" || b.type === "sdira";
      const cols: Record<string, unknown> = {
        organization_id: org,
        type: b.type,
        legal_name: b.legalName,
        tax_id_enc: b.taxId ? await cipher.encrypt(b.taxId, org) : null,
        tax_id_last4: b.taxId ? last4(b.taxId) : null,
        tax_id_hmac: b.taxId ? cipher.blindIndex(b.taxId, org) : null,
        custodian_name: isIra ? b.custodianName : null,
        custodian_tax_id_enc: isIra && b.custodianTaxId ? await cipher.encrypt(b.custodianTaxId, org) : null,
        custodian_tax_id_last4: isIra && b.custodianTaxId ? last4(b.custodianTaxId) : null,
        custodian_account_last4:
          isIra && b.custodianAccountNumber ? b.custodianAccountNumber.slice(-4) : null,
        fbo_titling: isIra
          ? (b.fboTitling ??
            fboTitling(
              b.custodianName!,
              `${contact.first_name} ${contact.last_name}`,
              b.custodianAccountNumber,
            ))
          : null,
      };
      const duplicates = cols.tax_id_hmac
        ? await tx<
            { id: string }[]
          >`SELECT id FROM investing_entities WHERE tax_id_hmac = ${cols.tax_id_hmac as Buffer}`
        : [];
      const [e] = await tx<EntityRow[]>`INSERT INTO investing_entities ${tx(cols)} RETURNING *`;
      await tx`INSERT INTO contact_entity_roles (organization_id, contact_id, entity_id, role)
               VALUES (${org}, ${b.contactId}, ${e!.id}, ${b.role})`;
      await audit({
        action: "create",
        objectType: "investing_entity",
        objectId: e!.id,
        diffs: {
          type: b.type,
          legal_name: b.legalName,
          tax_id: b.taxId ? "set" : null,
          contact_id: b.contactId,
        },
      });
      return { entity: entityOut(e!, false), possibleDuplicates: duplicates.map((d) => d.id) };
    });
    return reply.status(201).send(result);
  });

  r.patch(
    "/entities/:id",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({
          legalName: z.string().min(1).max(200).optional(),
          taxId: z.string().refine(isValidTaxId, "Invalid SSN/EIN").nullish(),
          distributionMethod: z.enum(["ach", "check", "wire", "manual"]).optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "entity:write", async (tx, p, audit) => {
        const [before] = await tx<
          EntityRow[]
        >`SELECT * FROM investing_entities WHERE id = ${req.params.id} FOR UPDATE`;
        if (!before) throw notFound();
        const b = req.body;
        const org = p.organizationId;
        const cols: Record<string, unknown> = {};
        if (b.legalName !== undefined) cols.legal_name = b.legalName;
        if (b.distributionMethod !== undefined) cols.distribution_method = b.distributionMethod;
        if (b.taxId !== undefined) {
          cols.tax_id_enc = b.taxId ? await cipher.encrypt(b.taxId, org) : null;
          cols.tax_id_last4 = b.taxId ? last4(b.taxId) : null;
          cols.tax_id_hmac = b.taxId ? cipher.blindIndex(b.taxId, org) : null;
        }
        if (Object.keys(cols).length === 0) return { entity: entityOut(before, false) };
        const [e] = await tx<
          EntityRow[]
        >`UPDATE investing_entities SET ${tx(cols)} WHERE id = ${req.params.id} RETURNING *`;
        await audit({
          action: "update",
          objectType: "investing_entity",
          objectId: req.params.id,
          diffs: {
            ...(b.legalName !== undefined
              ? { legal_name: { from: before.legal_name, to: b.legalName } }
              : {}),
            ...(b.distributionMethod !== undefined ? { distribution_method: b.distributionMethod } : {}),
            ...(b.taxId !== undefined ? { tax_id: b.taxId ? "changed" : "cleared" } : {}),
          },
        });
        return { entity: entityOut(e!, false) };
      }),
  );

  /** Reveal a full tax ID. Every reveal writes a read_sensitive audit entry (PLT-04 AC). */
  r.post(
    "/entities/:id/reveal-tax-id",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z
          .object({ field: z.enum(["taxId", "custodianTaxId"]).default("taxId") })
          .default({ field: "taxId" }),
      },
    },
    async (req) =>
      mutate(req, "entity:reveal_tax_id", async (tx, p, audit) => {
        if (isFieldMasked(p, "taxId")) throw notFound();
        const [e] = await tx<{ tax_id_enc: Buffer | null; custodian_tax_id_enc: Buffer | null }[]>`
          SELECT tax_id_enc, custodian_tax_id_enc FROM investing_entities WHERE id = ${req.params.id}`;
        if (!e) throw notFound();
        const blob = req.body.field === "taxId" ? e.tax_id_enc : e.custodian_tax_id_enc;
        if (!blob) throw notFound();
        const value = await cipher.decrypt(blob, p.organizationId);
        await audit({
          action: "read_sensitive",
          objectType: "investing_entity",
          objectId: req.params.id,
          diffs: { field: req.body.field },
        });
        return { value };
      }),
  );
}
