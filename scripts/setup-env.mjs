// SPDX-License-Identifier: AGPL-3.0-only
/* global console, process */
// Create a local .env from .env.example, filling blank secrets with fresh random values.
// Never overwrites an existing .env. Development only; production secrets come from your platform.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.log(".env already exists; leaving it unchanged.");
  process.exit(0);
}
const generated = new Set(["KEK_BASE64", "HMAC_KEY_BASE64", "SESSION_SECRET"]);
const out = readFileSync(".env.example", "utf8")
  .split("\n")
  .map((line) => {
    const m = /^([A-Z0-9_]+)=$/.exec(line);
    return m && generated.has(m[1]) ? `${m[1]}=${randomBytes(32).toString("base64")}` : line;
  })
  .join("\n");
writeFileSync(".env", out, { mode: 0o600 });
console.log("Wrote .env with new local secrets.");
