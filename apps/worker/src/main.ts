// SPDX-License-Identifier: AGPL-3.0-only
import { PgBoss } from "pg-boss";
import nodemailer from "nodemailer";
import { createPool } from "@os/db";
import {
  createObjectStore,
  createScanner,
  loadConfig,
  processK1Batch,
  processReportJob,
  processSubscriptionPdf,
} from "@os/api";
import { drainOutbox } from "./outbox";

/**
 * Background worker: pg-boss schedules the periodic jobs (with retries and a single active run per
 * queue); the jobs themselves find due work through RLS-safe discovery functions.
 */
const config = loadConfig();
const sql = createPool(config.databaseUrl, { max: 4 });
const store = createObjectStore(config);
const scanner = createScanner(config);
const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST ?? "localhost",
  port: Number(process.env.SMTP_PORT ?? 1025),
  secure: process.env.SMTP_SECURE === "true",
  ...(process.env.SMTP_USER
    ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } }
    : {}),
});
const from = process.env.MAIL_FROM ?? "Open Syndicator <no-reply@localhost>";

// pg-boss keeps its own schema; it needs a role that can create it (the owner URL).
const boss = new PgBoss(
  process.env.PGBOSS_DATABASE_URL ?? process.env.DATABASE_OWNER_URL ?? config.databaseUrl,
);
boss.on("error", (e) => console.error("[pg-boss]", e));
await boss.start();

for (const q of ["outbox", "k1", "reports", "subscription-pdfs", "erase-bank-details"])
  await boss.createQueue(q, { policy: "singleton" });
await boss.schedule("outbox", "* * * * *");
await boss.schedule("k1", "* * * * *");
await boss.schedule("reports", "* * * * *");
await boss.schedule("subscription-pdfs", "* * * * *");
await boss.schedule("erase-bank-details", "17 * * * *");

await boss.work("outbox", async () => {
  const r = await drainOutbox(sql, mailer, {
    from,
    appOrigin: config.appOrigin,
    sessionSecret: config.sessionSecret,
  });
  if (r.sent || r.failed) console.log(`[outbox] sent=${r.sent} failed=${r.failed}`);
});

await boss.work("k1", async () => {
  const queued = await sql<{ organization_id: string; id: string }[]>`SELECT * FROM os_queued_k1_batches(5)`;
  for (const b of queued) {
    try {
      await processK1Batch({ sql, store, cipher: config.cipher, scanner }, b.organization_id, b.id);
      console.log(`[k1] processed batch ${b.id}`);
    } catch (e) {
      console.error(`[k1] batch ${b.id} failed: ${(e as Error).message}`);
    }
  }
});

await boss.work("reports", async () => {
  const queued = await sql<{ organization_id: string; id: string }[]>`SELECT * FROM os_queued_report_jobs(5)`;
  for (const j of queued) {
    try {
      await processReportJob({ sql, store, cipher: config.cipher }, j.organization_id, j.id);
      console.log(`[reports] finished ${j.id}`);
    } catch (e) {
      console.error(`[reports] ${j.id} failed: ${(e as Error).message}`);
    }
  }
});

// Signed subscription agreements. A download renders one on the spot if this hasn't run yet.
await boss.work("subscription-pdfs", async () => {
  const queued = await sql<
    { organization_id: string; id: string }[]
  >`SELECT * FROM os_queued_subscription_pdfs(20)`;
  for (const q of queued) {
    try {
      await processSubscriptionPdf({ sql, store }, q.organization_id, q.id);
    } catch (e) {
      console.error(`[subscription-pdfs] ${q.id} failed: ${(e as Error).message}`);
    }
  }
  if (queued.length) console.log(`[subscription-pdfs] processed ${queued.length}`);
});

console.log("worker started");

const shutdown = async () => {
  await boss.stop({ graceful: true });
  await sql.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Investors' account numbers are kept only until the payment is recorded, the distribution ends, or
// 30 days pass. Recording a payment erases them at once; this hourly sweep catches the rest.
await boss.work("erase-bank-details", async () => {
  const [row] = await sql<{ n: number }[]>`SELECT os_erase_stale_bank_details() AS n`;
  if (row?.n) console.log(`[erase-bank-details] erased ${row.n}`);
});
