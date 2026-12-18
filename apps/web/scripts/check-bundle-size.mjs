// SPDX-License-Identifier: AGPL-3.0-only
/* global console, process */
/**
 * JS budget per route (spec 6.2), measured gzipped after `next build`: the framework's root chunks
 * plus every chunk the route's layouts and page load. Investor-facing routes (portal, login, public
 * pages) get 200KB because investors are mostly on phones; GP app routes get 300KB (QUESTIONS #30).
 *
 *   pnpm --filter @os/web build && pnpm --filter @os/web check:bundle
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";

const KB = 1024;
const BUDGET = { gp: 300 * KB, default: 200 * KB };
const NEXT = join(import.meta.dirname, "..", ".next");
const require = createRequire(import.meta.url);

const manifest = JSON.parse(readFileSync(join(NEXT, "build-manifest.json"), "utf8"));
const rootFiles = manifest.rootMainFiles ?? [];

const gzSize = new Map();
const size = (file) => {
  if (!gzSize.has(file)) gzSize.set(file, gzipSync(readFileSync(join(NEXT, file))).length);
  return gzSize.get(file);
};

function* manifests(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* manifests(p);
    else if (name === "page_client-reference-manifest.js") yield p;
  }
}

globalThis.self = globalThis;
const rows = [];
for (const file of manifests(join(NEXT, "server", "app"))) {
  globalThis.__RSC_MANIFEST = {};
  require(file);
  for (const [route, m] of Object.entries(globalThis.__RSC_MANIFEST)) {
    if (route.startsWith("/_")) continue; // framework error pages
    const files = new Set(rootFiles);
    for (const chunks of Object.values(m.entryJSFiles ?? {})) for (const c of chunks) files.add(c);
    const total = [...files].reduce((a, f) => a + size(f), 0);
    const kind = route.startsWith("/(gp)") ? "gp" : "default";
    rows.push({ route: route.replace(/\/page$/, "") || "/", total, budget: BUDGET[kind] });
  }
  delete globalThis.__RSC_MANIFEST;
}
if (rows.length === 0) {
  console.error(`No routes found under ${relative(process.cwd(), NEXT)}. Run \`next build\` first.`);
  process.exit(1);
}

rows.sort((a, b) => b.total / b.budget - a.total / a.budget);
const over = rows.filter((r) => r.total > r.budget);
for (const r of rows) {
  const flag = r.total > r.budget ? "OVER" : "ok  ";
  console.log(`${flag} ${(r.total / KB).toFixed(1).padStart(6)}KB / ${r.budget / KB}KB  ${r.route}`);
}
if (over.length) {
  console.error(`\n${over.length} route(s) over the JS budget.`);
  process.exit(1);
}
console.log(`\nAll ${rows.length} routes are within the JS budget.`);
