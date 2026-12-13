// SPDX-License-Identifier: AGPL-3.0-only
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { ZodError } from "zod";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Sql } from "@os/db";
import type { Config } from "./config";
import { SESSION_COOKIE, loadSession } from "./auth/sessions";
import { loadPrincipal, sendError } from "./lib/context";
import { authRoutes } from "./routes/auth";
import { crmRoutes } from "./routes/crm";
import { fundRoutes } from "./routes/funds";
import { auditRoutes } from "./routes/audit";
import { publicRoutes, raiseRoutes } from "./routes/raise";
import { subscriptionRoutes } from "./routes/subscriptions";
import { capitalCallRoutes } from "./routes/capitalCalls";
import { distributionRoutes } from "./routes/distributions";
import { portalRoutes } from "./routes/portal";
import { documentRoutes } from "./routes/documents";
import { importRoutes } from "./routes/imports";
import { reportRoutes } from "./routes/reports";
import { communicationRoutes, trackingRoutes } from "./routes/communications";
import {
  DiskObjectStore,
  type MalwareScanner,
  type ObjectStore,
  createObjectStore,
} from "./integrations/storage";
import { devStorageRoutes } from "./routes/devStorage";
import { type BankVault, DevBankVault, UnconfiguredBankVault } from "./integrations/bankVault";
import { settingsRoutes } from "./routes/settings";
import { createScanner } from "./integrations/scanner";
import { dashboardRoutes } from "./routes/dashboard";

export interface AppDeps {
  sql: Sql;
  config: Config;
  logger?: boolean;
  /** Bank-token vault. Defaults to the dev vault outside production, and to none in production. */
  vault?: BankVault;
  /** Object storage. Defaults to S3 from config, or in-memory when S3 isn't configured (dev/test only). */
  store?: ObjectStore;
  scanner?: MalwareScanner;
}

/** JSON with bigint (money in cents) serialized as strings. */
function stringify(payload: unknown): string {
  return JSON.stringify(payload, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

export async function buildApp({
  sql,
  config,
  logger = false,
  vault,
  store,
  scanner,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger
      ? {
          // Never log cookies, auth headers or bodies (which can carry tax IDs).
          redact: ["req.headers.cookie", "req.headers.authorization", "res.headers['set-cookie']"],
        }
      : false,
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });
  app.decorate("sql", sql);
  app.decorate("config", config);
  app.decorateRequest("session", null);
  app.decorateRequest("principal", null);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setReplySerializer(stringify);

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: { info: { title: "Open Syndicator API", version: "0.1.0" } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  // Resolve the session and principal for every request.
  app.addHook("onRequest", async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    req.session = await loadSession(sql, token);
    if (req.session) req.principal = await loadPrincipal(sql, req.session);
  });

  app.setErrorHandler((err, req, reply) => {
    if (sendError(reply, err)) return;
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply
        .status(400)
        .send({ error: { code: "validation_error", message: "Invalid request", issues: err.validation } });
    }
    if (err instanceof ZodError) {
      return reply
        .status(400)
        .send({ error: { code: "validation_error", message: "Invalid request", issues: err.issues } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode === 429) {
      return reply.status(429).send({ error: { code: "rate_limited", message: "Too many requests" } });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply
        .status(e.statusCode)
        .send({ error: { code: e.code ?? "bad_request", message: e.message } });
    }
    req.log.error(err);
    if (process.env.OS_DEBUG_ERRORS) console.error(err);
    return reply.status(500).send({ error: { code: "internal", message: "Internal error" } });
  });

  app.get("/health", async () => ({ ok: true }));
  await app.register(authRoutes);
  await app.register(crmRoutes, { prefix: "/v1" });
  await app.register(fundRoutes, { prefix: "/v1" });
  await app.register(auditRoutes, { prefix: "/v1" });
  await app.register(raiseRoutes, { prefix: "/v1" });
  await app.register(subscriptionRoutes, { prefix: "/v1" });
  await app.register(capitalCallRoutes, { prefix: "/v1" });
  const bankVault =
    vault ?? (process.env.NODE_ENV === "production" ? new UnconfiguredBankVault() : new DevBankVault());
  await app.register(distributionRoutes, { prefix: "/v1", vault: bankVault });
  await app.register(portalRoutes, { prefix: "/v1" });
  await app.register(importRoutes, { prefix: "/v1" });
  await app.register(communicationRoutes, { prefix: "/v1" });
  await app.register(settingsRoutes, { prefix: "/v1" });
  await app.register(dashboardRoutes, { prefix: "/v1" });
  await app.register(trackingRoutes);
  const objectStore = store ?? createObjectStore(config);
  if (objectStore instanceof DiskObjectStore) await app.register(devStorageRoutes, { store: objectStore });
  await app.register(reportRoutes, { prefix: "/v1", store: objectStore });
  await app.register(documentRoutes, {
    prefix: "/v1",
    store: objectStore,
    scanner: scanner ?? createScanner(config),
  });
  await app.register(publicRoutes);

  // Subscription agreement PDFs (SUB-01).
  const { subscriptionPdfRoutes } = await import("./routes/subscriptionPdfs");
  await app.register(subscriptionPdfRoutes, { prefix: "/v1", store: objectStore });
  return app;
}
