// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Create a GP organization and its first admin. Use this when self-service signup is off
 * (ALLOW_SIGNUP unset, the default).
 *
 *   pnpm create-admin --email you@example.com --name "Your Name" --org "Example Capital" --slug example
 *
 * The password comes from ADMIN_PASSWORD, or a random one is generated and printed once. The admin
 * sets up an authenticator app or passkey at first sign-in (MFA is required for GP roles).
 * Runs through the real signup route in-process, so validation and the audit entry are the same.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { createPool } from "@os/db";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    org: { type: "string" },
    slug: { type: "string" },
  },
});
const { email, name, org, slug } = values;
if (!email || !name || !org || !slug) {
  console.error(
    'Usage: pnpm create-admin --email you@example.com --name "Your Name" --org "Example Capital" --slug example',
  );
  process.exit(1);
}

const password = process.env.ADMIN_PASSWORD ?? randomBytes(15).toString("base64url");
const config = loadConfig({ ...process.env, ALLOW_SIGNUP: "true" });
const sql = createPool(config.databaseUrl, { max: 2 });
const app = await buildApp({ sql, config });

try {
  const res = await app.inject({
    method: "POST",
    url: "/auth/signup",
    headers: { "content-type": "application/json", "x-forwarded-for": "127.0.0.1" },
    payload: JSON.stringify({
      email,
      password,
      displayName: name,
      organizationName: org,
      organizationSlug: slug,
    }),
  });
  if (res.statusCode !== 201) {
    const err = res.json() as { error?: { message?: string } };
    console.error(`Could not create the admin: ${err.error?.message ?? res.body}`);
    process.exitCode = 1;
  } else {
    console.log(`Created organization "${org}" (${slug}) with admin ${email}.`);
    if (!process.env.ADMIN_PASSWORD) console.log(`Password (shown once): ${password}`);
    console.log(`Sign in at ${config.appOrigin}/login and set up an authenticator app or passkey.`);
  }
} finally {
  await app.close();
  await sql.end();
}
