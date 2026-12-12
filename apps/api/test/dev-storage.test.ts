// SPDX-License-Identifier: AGPL-3.0-only
/** Dev disk store: signed upload/download URLs through the API, tamper and traversal rejected. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPool } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { DiskObjectStore } from "../src/integrations/storage";

let app: FastifyInstance;
let dir: string;
let store: DiskObjectStore;
let sql: ReturnType<typeof createPool>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "os-devstore-"));
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    SESSION_SECRET: Buffer.alloc(32, 1).toString("base64"),
    KEK_BASE64: Buffer.alloc(32, 2).toString("base64"),
    HMAC_KEY_BASE64: Buffer.alloc(32, 3).toString("base64"),
  });
  sql = createPool(config.databaseUrl, { max: 1 });
  store = new DiskObjectStore(dir, "http://localhost:3000/api", Buffer.alloc(32, 9));
  app = await buildApp({ sql, config, store });
});
afterAll(async () => {
  await app.close();
  await sql.end();
  await rm(dir, { recursive: true, force: true });
});

const path = (url: string) => url.replace("http://localhost:3000/api", "");

describe("dev storage", () => {
  it("round-trips an upload and download through signed URLs", async () => {
    const put = await store.presignPut("org/x/docs/a.pdf", "application/pdf");
    expect(put).toMatch(/^http:\/\/localhost:3000\/api\/dev-storage\//);
    const res = await app.inject({
      method: "PUT",
      url: path(put),
      headers: { "content-type": "application/pdf" },
      payload: Buffer.from("%PDF-1.4 hi"),
    });
    expect(res.statusCode).toBe(200);
    expect(Buffer.from(await store.get("org/x/docs/a.pdf")).toString()).toBe("%PDF-1.4 hi");

    const get = await store.presignGet("org/x/docs/a.pdf", "Report.pdf");
    const dl = await app.inject({ method: "GET", url: path(get) });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-disposition"]).toBe('attachment; filename="Report.pdf"');
    expect(dl.body).toBe("%PDF-1.4 hi");
  });

  it("rejects tampered signatures, wrong operations and expired URLs", async () => {
    const put = await store.presignPut("org/x/docs/b.pdf", "application/pdf");
    const tampered = put.replace("b.pdf", "c.pdf");
    expect(
      (
        await app.inject({
          method: "PUT",
          url: path(tampered),
          payload: "x",
          headers: { "content-type": "application/pdf" },
        })
      ).statusCode,
    ).toBe(403);
    // A PUT URL can't be used to download.
    expect((await app.inject({ method: "GET", url: path(put) })).statusCode).toBe(403);
    const exp = Math.floor(Date.now() / 1000) - 1;
    const expired = `/dev-storage/${encodeURIComponent("org/x/docs/b.pdf")}?op=put&exp=${exp}&sig=${store.sign("put", "org/x/docs/b.pdf", exp)}`;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: expired,
          payload: "x",
          headers: { "content-type": "application/pdf" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("refuses keys that would escape the storage root", async () => {
    await expect(store.put("../escape.txt", new Uint8Array([1]))).rejects.toThrow(/Invalid storage key/);
    await expect(store.get("org/../../etc/passwd")).rejects.toThrow(/Invalid storage key/);
  });
});
