// SPDX-License-Identifier: AGPL-3.0-only
import { createPool } from "@os/db";
import { buildApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const sql = createPool(config.databaseUrl);
const app = await buildApp({ sql, config, logger: true });
const port = Number(process.env.PORT ?? 4000);
await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.close();
    await sql.end();
    process.exit(0);
  });
}
