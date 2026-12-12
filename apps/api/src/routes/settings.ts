// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { mutate, read } from "../lib/context";

/**
 * Organization settings. NACHA originator settings are saved once per organization and used by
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
}
