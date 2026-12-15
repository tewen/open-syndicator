// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Seed a local demo organization through the real API (in-process, so every rule and audit entry
 * applies). Development only: refuses to run with NODE_ENV=production.
 *
 *   pnpm --filter @os/api seed:demo
 *
 * Prints the GP admin login (with the TOTP secret to add to an authenticator app) and an LP login.
 * All names are fictional.
 */
import { randomBytes } from "node:crypto";
import { createPool } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { totp } from "../src/auth/totp";
// Dependency-free QR encoder shared with the web app's MFA setup screen.
import { encodeQr } from "../../web/src/lib/qr";

if (process.env.NODE_ENV === "production") {
  console.error("seed:demo refuses to run in production");
  process.exit(1);
}

// The seed signs up through the API, so it enables signup for this in-process app only.
const config = loadConfig({ ...process.env, ALLOW_SIGNUP: "true" });
const sql = createPool(config.databaseUrl, { max: 2 });
const app = await buildApp({ sql, config });

function client() {
  let cookie = "";
  return async function call<T = Record<string, unknown>>(
    method: string,
    url: string,
    body?: unknown,
    expect = [200, 201],
  ): Promise<T> {
    const res = await app.inject({
      method: method as "GET",
      url,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        "x-forwarded-for": "127.0.0.1",
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    const set = res.headers["set-cookie"];
    for (const c of Array.isArray(set) ? set : set ? [set] : []) {
      const [pair] = c.split(";");
      const [name] = pair!.split("=");
      cookie = [...cookie.split("; ").filter((x) => x && !x.startsWith(`${name}=`)), pair!].join("; ");
    }
    if (!expect.includes(res.statusCode))
      throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body}`);
    return (res.headers["content-type"]?.includes("json") ? res.json() : res.body) as T;
  };
}

const slug = process.env.DEMO_SLUG ?? "demo";
const gpEmail = `admin@${slug}.example.test`;
const gpPassword = process.env.DEMO_PASSWORD ?? `demo-${randomBytes(12).toString("base64url")}`;

const gp = client();
try {
  await gp(
    "POST",
    "/auth/signup",
    {
      email: gpEmail,
      password: gpPassword,
      displayName: "Demo Admin",
      organizationName: "Demo Capital",
      organizationSlug: slug,
    },
    [201],
  );
} catch (e) {
  console.error(
    `Couldn't create the demo org (already seeded? set DEMO_SLUG to make another).\n${(e as Error).message}`,
  );
  await app.close();
  await sql.end();
  process.exit(1);
}
const { secret } = await gp<{ secret: string }>("POST", "/auth/totp/setup");
await gp("POST", "/auth/totp/enable", { code: totp(secret) });

// Fund, class, offering.
const { fund } = await gp<{ fund: { id: string } }>("POST", "/v1/funds", { name: "Maple Street Apartments" });
await gp("POST", `/v1/funds/${fund.id}/classes`, {
  name: "Class A",
  unitPriceCents: "100",
  classOwnershipPct: "1",
});
await gp("POST", "/v1/offerings", {
  fundId: fund.id,
  slug: "oak-ridge",
  name: "Oak Ridge Townhomes",
  summary: "A 48-unit townhome community. Value-add business plan with a five-year hold.",
  keyTerms: { "Target raise": "$4,000,000", "Preferred return": "8%", Hold: "5 years" },
  status: "private",
  minInvestmentCents: "5000000",
  targetRaiseCents: "400000000",
});

// Investors and opening positions via the CSV importer.
const investors = [
  ["avery.lane", "Avery", "Lane", "Avery Lane", "individual", "250000", "2023-03-01"],
  ["blake.morgan", "Blake", "Morgan", "Morgan Family Trust", "trust", "500000", "2023-03-01"],
  ["casey.reed", "Casey", "Reed", "Reed Holdings LLC", "llc", "150000", "2023-03-15"],
  ["devon.park", "Devon", "Park", "Devon Park", "individual", "100000", "2023-04-01"],
  ["emery.quinn", "Emery", "Quinn", "Quinn Retirement Trust", "trust", "300000", "2023-04-01"],
];
const positionsCsv = [
  "email,first_name,last_name,entity_name,entity_type,fund,class,commitment,contributed,effective_date",
  ...investors.map(
    ([u, f, l, e, t, amt, d]) =>
      `${u}@${slug}.example.test,${f},${l},${e},${t},Maple Street Apartments,Class A,${amt},${amt},${d}`,
  ),
].join("\n");
await gp("POST", "/v1/imports", { kind: "positions", csv: positionsCsv, dryRun: false }, [201]);

// Two years of quarterly preferred-return distributions (8%/yr) as imported history.
const ledger = ["email,entity_name,fund,class,type,date,amount,method"];
for (const [u, , , e, , amt] of investors) {
  for (const q of [
    "2023-12-31",
    "2024-03-31",
    "2024-06-30",
    "2024-09-30",
    "2024-12-31",
    "2025-03-31",
    "2025-06-30",
    "2025-09-30",
  ]) {
    ledger.push(
      `${u}@${slug}.example.test,${e},Maple Street Apartments,Class A,pref_paid,${q},${(Number(amt) * 0.02).toFixed(2)},ach`,
    );
  }
}
await gp("POST", "/v1/imports", { kind: "ledger", csv: ledger.join("\n"), dryRun: false }, [201]);
await gp("POST", `/v1/funds/${fund.id}/navs`, { asOf: "2025-09-30", navCents: "158000000" });

// Standard waterfall plan, ready for a distribution draft.
const cap = await gp<{ classes: { id: string }[] }>("GET", `/v1/funds/${fund.id}/cap-table`);
const classId = cap.classes[0]!.id;
await gp("POST", `/v1/funds/${fund.id}/waterfall-plans`, {
  name: "8% pref, 20% promote",
  tiers: [
    { id: "roc", type: "return_of_capital", classes: [classId] },
    { id: "pref", type: "preferred_return", classes: [classId], rate: "0.08" },
    { id: "catchup", type: "catch_up", classes: [classId], targetGpShare: "0.20" },
    { id: "split", type: "split", classes: [classId], gpShare: "0.20" },
  ],
});

// An investor update.
const { communication } = await gp<{ communication: { id: string } }>("POST", "/v1/communications", {
  subject: "Q3 2025 property update",
  bodyMarkdown:
    "## Highlights\n\n- Occupancy reached 96%.\n- Roof replacement finished on budget.\n\nThank you for your continued trust.",
  audience: { funds: [fund.id] },
});
await gp("POST", `/v1/communications/${communication.id}/send`, {});

// LP login for the first investor.
const lpEmail = `${investors[0]![0]}@${slug}.example.test`;
let lpLine = "(LP invite skipped: contact not found)";
const lpPassword = process.env.DEMO_PASSWORD ?? `lp-${randomBytes(12).toString("base64url")}`;
const contactId = (
  await gp<{ items: { id: string; email: string }[] }>("GET", `/v1/contacts?q=${encodeURIComponent(lpEmail)}`)
).items.find((c) => c.email === lpEmail)?.id;
if (contactId) {
  const { devToken } = await gp<{ devToken: string }>("POST", "/v1/invitations", {
    email: lpEmail,
    role: "lp_investor",
    contactId,
  });
  const lp = client();
  await lp("POST", "/auth/invitations/accept", {
    token: devToken,
    password: lpPassword,
    displayName: "Avery Lane",
  });
  lpLine = `${lpEmail} / ${lpPassword}`;
}

/** QR code for the terminal: two module rows per line, dark modules on a light background. */
function terminalQr(text: string): string {
  const modules = encodeQr(text);
  const quiet = 2;
  const size = modules.length + quiet * 2;
  const dark = (r: number, c: number) => modules[r - quiet]?.[c - quiet] === true;
  const lines: string[] = [];
  for (let r = 0; r < size; r += 2) {
    let line = "";
    for (let c = 0; c < size; c++) {
      const top = dark(r, c);
      const bottom = r + 1 < size && dark(r + 1, c);
      line += top ? (bottom ? " " : "\u2584") : bottom ? "\u2580" : "\u2588";
    }
    lines.push(`  ${line}`);
  }
  return lines.join("\n");
}

const otpauth = `otpauth://totp/Open%20Syndicator:${encodeURIComponent(gpEmail)}?secret=${secret}&issuer=Open%20Syndicator`;

console.log(`
Demo organization "Demo Capital" (slug: ${slug}) is ready.

GP admin   ${gpEmail} / ${gpPassword}
  TOTP     scan this with an authenticator app, or enter the setup key ${secret.match(/.{1,4}/g)!.join(" ")}

${terminalQr(otpauth)}

           ${otpauth}
LP         ${lpLine}

App: ${config.appOrigin}   Mail (dev): http://localhost:8025
`);
await app.close();
await sql.end();
