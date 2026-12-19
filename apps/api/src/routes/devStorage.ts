// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DiskObjectStore } from "../integrations/storage";

/** Dev-only stand-in for S3 presigned URLs, backed by DiskObjectStore. Never registered in production. */
export async function devStorageRoutes(app: FastifyInstance, opts: { store: DiskObjectStore }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { store } = opts;
  // Accept any upload body as raw bytes (PDFs, ZIPs), scoped to this plugin.
  app.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 60 * 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );
  const q = z.object({
    op: z.enum(["put", "get"]),
    exp: z.coerce.number(),
    sig: z.string().max(100),
    filename: z.string().max(200).optional(),
  });
  const params = z.object({ key: z.string().max(500) });

  r.put("/dev-storage/:key", { schema: { params, querystring: q } }, async (req, reply) => {
    const { op, exp, sig } = req.query;
    if (op !== "put" || !store.verify("put", req.params.key, exp, sig))
      return reply.status(403).send({ error: { code: "forbidden", message: "Bad or expired upload URL" } });
    await store.put(req.params.key, new Uint8Array(req.body as Buffer));
    return reply.status(200).send();
  });

  r.get("/dev-storage/:key", { schema: { params, querystring: q } }, async (req, reply) => {
    const { op, exp, sig, filename } = req.query;
    if (op !== "get" || !store.verify("get", req.params.key, exp, sig))
      return reply.status(403).send({ error: { code: "forbidden", message: "Bad or expired download URL" } });
    const body = await store.get(req.params.key).catch(() => null);
    if (!body) return reply.status(404).send();
    return reply
      .type("application/octet-stream")
      .header(
        "content-disposition",
        `attachment; filename="${(filename ?? "download").replace(/["\r\n]/g, "")}"`,
      )
      .header("cache-control", "no-store")
      .send(Buffer.from(body));
  });
}
