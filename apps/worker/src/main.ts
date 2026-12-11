import { PgBoss } from "pg-boss";
import nodemailer from "nodemailer";
import { createPool } from "@os/db";
import { MemoryObjectStore, S3ObjectStore, loadConfig, processK1Batch, processReportJob } from "@os/api";
import { drainOutbox } from "./outbox";

/**
 * Background worker: pg-boss schedules the periodic jobs (with retries and a single active run per
 * queue); the jobs themselves find due work through RLS-safe discovery functions.
 */
const config = loadConfig();
const sql = createPool(config.databaseUrl, { max: 4 });
const store = config.s3
  ? new S3ObjectStore(config.s3.bucket, config.s3)
  : process.env.NODE_ENV === "production"
    ? (() => {
        throw new Error("S3 storage must be configured in production");
      })()
    : new MemoryObjectStore();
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

for (const q of ["outbox", "k1", "reports"]) await boss.createQueue(q, { policy: "singleton" });
await boss.schedule("outbox", "* * * * *");
await boss.schedule("k1", "* * * * *");
await boss.schedule("reports", "* * * * *");

await boss.work("outbox", async () => {
  const r = await drainOutbox(sql, mailer, { from, appOrigin: config.appOrigin });
  if (r.sent || r.failed) console.log(`[outbox] sent=${r.sent} failed=${r.failed}`);
});

await boss.work("k1", async () => {
  const queued = await sql<{ organization_id: string; id: string }[]>`SELECT * FROM os_queued_k1_batches(5)`;
  for (const b of queued) {
    try {
      await processK1Batch({ sql, store, cipher: config.cipher }, b.organization_id, b.id);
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

console.log("worker started");

const shutdown = async () => {
  await boss.stop({ graceful: true });
  await sql.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
