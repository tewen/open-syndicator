// SPDX-License-Identifier: AGPL-3.0-only
import { buildApp, loadConfig } from "@os/api";
import { createPool } from "@os/db";

/**
 * Runs the Fastify API inside the web app, for hosts without a separate API process (Vercel).
 * Everywhere else next.config.ts rewrites /api to API_ORIGIN and this route is never reached.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

async function start() {
  const config = loadConfig();
  // Each serverless instance has its own pool, so keep it small.
  const sql = createPool(config.databaseUrl, { max: 3 });
  try {
    const app = await buildApp({ sql, config, logger: true, docs: false });
    await app.ready();
    return app;
  } catch (e) {
    await sql.end();
    throw e;
  }
}

let starting: ReturnType<typeof start> | undefined;

/** One app per instance, started on the first request; a failed start is retried on the next one. */
function getApp() {
  starting ??= start().catch((e: unknown) => {
    starting = undefined;
    throw e;
  });
  return starting;
}

// Connection-level headers: the platform sets its own for the response it sends.
const SKIP_RESPONSE_HEADERS = new Set(["connection", "content-length", "keep-alive", "transfer-encoding"]);

async function handle(request: Request): Promise<Response> {
  const app = await getApp();
  const url = new URL(request.url);
  const body = Buffer.from(await request.arrayBuffer());
  const res = await app.inject({
    method: request.method as "GET",
    url: (url.pathname.replace(/^\/api(?=\/|$)/, "") || "/") + url.search,
    headers: Object.fromEntries(request.headers),
    ...(body.length ? { payload: body } : {}),
  });

  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined || SKIP_RESPONSE_HEADERS.has(name)) continue;
    // Set-Cookie can repeat, and must not be joined into one header.
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, String(v));
  }
  const noBody = request.method === "HEAD" || [204, 205, 304].includes(res.statusCode);
  return new Response(noBody ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers });
}

export {
  handle as DELETE,
  handle as GET,
  handle as HEAD,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
};
