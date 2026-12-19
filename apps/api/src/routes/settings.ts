// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { badRequest, conflict, mutate, notFound, read } from "../lib/context";

/**
 * Organization settings: profile and branding, safeguards, the GP team, and NACHA originator
 * details. NACHA originator settings are saved once per organization and used by
 * every NACHA export (fields in the export request override them for that file).
 */
export const nachaSettingsSchema = z.object({
  immediateDestination: z.string().regex(/^\d{9}$/, "9-digit routing number"),
  immediateDestinationName: z.string().max(23),
  immediateOrigin: z.string().max(10),
  immediateOriginName: z.string().max(23),
  companyName: z.string().max(16),
  companyIdentification: z.string().max(10),
  originatingDfiId: z.string().regex(/^\d{8}$/, "8-digit ODFI ID"),
  secCode: z.enum(["PPD", "CCD"]).default("PPD"),
});
export type NachaSettings = z.infer<typeof nachaSettingsSchema>;

/**
 * Branding is limited to tokens the web app validates again before use: a hex primary color and
 * an https logo URL. Tenant CSS or markup is never accepted.
 */
const brandingSchema = z.object({
  primaryColor: z
    .string()
    .regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/, "Use a hex color such as #1d5b85")
    .nullable()
    .optional(),
  logoUrl: z
    .url({ protocol: /^https$/, error: "Use an https:// URL" })
    .max(2000)
    .nullable()
    .optional(),
});

const GP_ROLES = ["gp_admin", "gp_staff", "gp_readonly"] as const;

interface OrgRow {
  id: string;
  name: string;
  slug: string;
  branding_json: { primaryColor?: string; logoUrl?: string };
  dual_control_distributions: boolean;
  require_document_review: boolean;
  mfa_required: boolean;
}

const orgOut = (o: OrgRow) => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  branding: { primaryColor: o.branding_json.primaryColor ?? null, logoUrl: o.branding_json.logoUrl ?? null },
  dualControlDistributions: o.dual_control_distributions,
  requireDocumentReview: o.require_document_review,
  mfaRequired: o.mfa_required,
});

export async function settingsRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get("/settings/nacha", async (req) =>
    read(req, "bank:read", async (tx, p) => {
      const [o] = await tx<{ nacha_settings_json: Partial<NachaSettings> }[]>`
        SELECT nacha_settings_json FROM organizations WHERE id = ${p.organizationId}`;
      const saved = o?.nacha_settings_json ?? {};
      return { settings: Object.keys(saved).length ? saved : null };
    }),
  );

  /** Changing where money is sent from is a bank change: step-up with a second factor, audited. */
  r.put("/settings/nacha", { schema: { body: nachaSettingsSchema } }, async (req) =>
    mutate(req, "bank:write", async (tx, p, audit) => {
      const [o] = await tx<{ nacha_settings_json: Partial<NachaSettings> }[]>`
        SELECT nacha_settings_json FROM organizations WHERE id = ${p.organizationId}`;
      await tx`UPDATE organizations SET nacha_settings_json = ${tx.json(req.body as never)} WHERE id = ${p.organizationId}`;
      await audit({
        action: "update",
        objectType: "organization",
        objectId: p.organizationId,
        diffs: { nacha_settings: { from: o?.nacha_settings_json ?? {}, to: req.body } },
      });
      return { settings: req.body };
    }),
  );

  // ---------------- Organization profile and branding ----------------
  r.get("/settings/organization", async (req) =>
    read(req, "org:read", async (tx, p) => {
      const [o] = await tx<OrgRow[]>`SELECT * FROM organizations WHERE id = ${p.organizationId}`;
      return { organization: orgOut(o!) };
    }),
  );

  r.patch(
    "/settings/organization",
    {
      schema: {
        body: z.object({
          name: z.string().trim().min(1).max(200).optional(),
          branding: brandingSchema.optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "org:update", async (tx, p, audit) => {
        const [before] = await tx<
          OrgRow[]
        >`SELECT * FROM organizations WHERE id = ${p.organizationId} FOR UPDATE`;
        const branding = { ...before!.branding_json };
        for (const [k, v] of Object.entries(req.body.branding ?? {})) {
          if (v === null || v === undefined) delete branding[k as keyof typeof branding];
          else branding[k as keyof typeof branding] = v;
        }
        const name = req.body.name ?? before!.name;
        const [after] = await tx<OrgRow[]>`
          UPDATE organizations SET name = ${name}, branding_json = ${tx.json(branding)}, updated_at = now()
          WHERE id = ${p.organizationId} RETURNING *`;
        await audit({
          action: "update",
          objectType: "organization",
          objectId: p.organizationId,
          diffs: {
            ...(name !== before!.name ? { name: { from: before!.name, to: name } } : {}),
            ...(req.body.branding ? { branding: { from: before!.branding_json, to: branding } } : {}),
          },
        });
        return { organization: orgOut(after!) };
      }),
  );

  // ---------------- Safeguards ----------------
  /** Safeguards protect money and investor documents, so changing them needs a second factor. */
  r.patch(
    "/settings/security",
    {
      schema: {
        body: z.object({
          dualControlDistributions: z.boolean().optional(),
          requireDocumentReview: z.boolean().optional(),
        }),
      },
    },
    async (req) =>
      mutate(req, "org:security", async (tx, p, audit) => {
        const [before] = await tx<
          OrgRow[]
        >`SELECT * FROM organizations WHERE id = ${p.organizationId} FOR UPDATE`;
        const dual = req.body.dualControlDistributions ?? before!.dual_control_distributions;
        const review = req.body.requireDocumentReview ?? before!.require_document_review;
        const [after] = await tx<OrgRow[]>`
          UPDATE organizations SET dual_control_distributions = ${dual}, require_document_review = ${review}, updated_at = now()
          WHERE id = ${p.organizationId} RETURNING *`;
        await audit({
          action: "update",
          objectType: "organization",
          objectId: p.organizationId,
          diffs: {
            dual_control_distributions: { from: before!.dual_control_distributions, to: dual },
            require_document_review: { from: before!.require_document_review, to: review },
          },
        });
        return { organization: orgOut(after!) };
      }),
  );

  // ---------------- GP team ----------------
  // Memberships are also visible to their own user across organizations (for the org switcher),
  // so every query here filters by organization explicitly.
  r.get("/settings/members", async (req) =>
    read(req, "org:read", async (tx, p) => {
      const members = await tx<
        {
          id: string;
          user_id: string;
          email: string;
          display_name: string | null;
          role: string;
          created_at: Date;
          disabled_at: Date | null;
          mfa_enrolled: boolean;
        }[]
      >`
        SELECT m.id, m.user_id, u.email, u.display_name, m.role, m.created_at, m.disabled_at,
               (u.totp_enabled_at IS NOT NULL OR EXISTS (SELECT 1 FROM webauthn_credentials w WHERE w.user_id = u.id)) AS mfa_enrolled
        FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = ${p.organizationId} AND m.role IN ('gp_admin', 'gp_staff', 'gp_readonly')
        ORDER BY m.disabled_at NULLS FIRST, lower(coalesce(u.display_name, u.email))`;
      const invitations = await tx<
        { id: string; email: string; role: string; created_at: Date; expires_at: Date }[]
      >`
        SELECT id, email, role, created_at, expires_at FROM invitations
        WHERE role IN ('gp_admin', 'gp_staff', 'gp_readonly') AND accepted_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC`;
      return {
        members: members.map((m) => ({
          id: m.id,
          userId: m.user_id,
          email: m.email,
          displayName: m.display_name,
          role: m.role,
          createdAt: m.created_at,
          disabledAt: m.disabled_at,
          mfaEnrolled: m.mfa_enrolled,
        })),
        invitations: invitations.map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          createdAt: i.created_at,
          expiresAt: i.expires_at,
        })),
      };
    }),
  );

  /**
   * Change a team member's role or access. You can't change your own membership, and the
   * organization always keeps at least one active admin.
   */
  r.patch(
    "/settings/members/:id",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ role: z.enum(GP_ROLES).optional(), disabled: z.boolean().optional() }),
      },
    },
    async (req) =>
      mutate(req, "members:manage", async (tx, p, audit) => {
        // Lock the active admins first, in a fixed order, so two admins demoting each other at the
        // same moment serialize (instead of deadlocking) and the second sees the first's change.
        const admins = await tx<{ id: string; user_id: string }[]>`
          SELECT id, user_id FROM memberships
          WHERE organization_id = ${p.organizationId} AND role = 'gp_admin' AND disabled_at IS NULL
          ORDER BY id FOR UPDATE`;
        const [m] = await tx<{ id: string; user_id: string; role: string; disabled_at: Date | null }[]>`
          SELECT id, user_id, role, disabled_at FROM memberships
          WHERE id = ${req.params.id} AND organization_id = ${p.organizationId}
            AND role IN ('gp_admin', 'gp_staff', 'gp_readonly') FOR UPDATE`;
        if (!m) throw notFound();
        if (m.user_id === p.userId) throw badRequest("You can't change your own access", "own_membership");
        const role = req.body.role ?? m.role;
        const disabled = req.body.disabled ?? m.disabled_at !== null;
        // Normally the acting admin remains, but a concurrent change may have just demoted them.
        if (!admins.some((a) => a.user_id === p.userId))
          throw conflict("Your admin access changed. Reload and try again.", "not_admin");
        if (m.role === "gp_admin" && (role !== "gp_admin" || disabled) && !admins.some((a) => a.id !== m.id))
          throw conflict("The organization needs at least one active admin", "last_admin");
        await tx`
          UPDATE memberships SET role = ${role},
            disabled_at = ${disabled ? (m.disabled_at ?? new Date()) : null}
          WHERE id = ${m.id}`;
        await audit({
          action: "update",
          objectType: "membership",
          objectId: m.id,
          diffs: {
            ...(role !== m.role ? { role: { from: m.role, to: role } } : {}),
            ...(disabled !== (m.disabled_at !== null) ? { disabled: { from: !disabled, to: disabled } } : {}),
          },
        });
        return { ok: true };
      }),
  );

  r.delete("/settings/invitations/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req) =>
    mutate(req, "members:manage", async (tx, _p, audit) => {
      const [inv] = await tx<{ id: string }[]>`
        UPDATE invitations SET expires_at = now()
        WHERE id = ${req.params.id} AND accepted_at IS NULL AND expires_at > now() RETURNING id`;
      if (!inv) throw notFound();
      await audit({ action: "delete", objectType: "invitation", objectId: inv.id, diffs: { revoked: true } });
      return { ok: true };
    }),
  );
}
