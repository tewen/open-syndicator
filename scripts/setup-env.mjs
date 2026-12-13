// SPDX-License-Identifier: AGPL-3.0-only
/* global console, process */
// Create a local .env from .env.example, filling blank secrets with fresh random values.
// Never overwrites an existing file. `--out .env.production` writes a starting point for a
// production env file instead; its other values are development defaults to replace (see
// docs/DEPLOYMENT.md).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { out: { type: "string", default: ".env" } } });
const target = values.out;
if (existsSync(target)) {
  console.log(`${target} already exists; leaving it unchanged.`);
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
writeFileSync(target, out, { mode: 0o600 });
console.log(`Wrote ${target} with new secrets.`);
