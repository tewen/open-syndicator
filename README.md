# Open Syndicator

Open-source investor management for real estate syndicators and private fund GPs: investor CRM,
deal rooms, digital subscriptions with e-sign, cap tables, capital calls, waterfall distributions,
K-1 delivery and an LP portal, built on one investor record.

> **Status:** early proof of concept, under active development. Not ready for production use.

## Why

- **Transparent pricing and no lock-in.** Full data export and an open API from day one.
- **A tested, auditable waterfall engine.** Every worked example in the spec is a unit test.
- **Security by default.** Mandatory MFA with passkeys for GP users, Postgres row-level security
  for tenant isolation, field-level encryption for tax IDs, tokenized bank data, and a
  hash-chained, append-only audit log.
- **Mobile first** for GP admins as well as LPs.

## Repository layout

| Path               | What it is                                                         |
| ------------------ | ------------------------------------------------------------------ |
| `apps/web`         | Next.js web app and PWA (GP admin and LP portal)                   |
| `apps/api`         | Fastify API with OpenAPI                                           |
| `apps/worker`      | Background jobs (pg-boss)                                          |
| `apps/site`        | Static marketing page for opensyndicator.com                       |
| `packages/finance` | Waterfall, pref, capital call, ownership and IRR math (decimal.js) |
| `packages/nacha`   | NACHA ACH file, positive-pay and payment register exports          |
| `packages/db`      | SQL migrations, row-level security policies and the DB client      |

## Development

Requires Node 24, pnpm (via corepack) and Docker.

```sh
corepack enable pnpm
pnpm install
pnpm services:up         # docker compose up -d: Postgres 18 and Mailpit (dev mail at http://localhost:8025)
pnpm setup:env           # writes .env with fresh local secrets (never overwrites)
pnpm dev                 # migrates, then runs the API (:4000), worker and web app (:3000)
pnpm seed:demo           # optional: demo org, investors, history, and printed GP/LP logins
```

The demo seed prints a GP admin login with a TOTP secret (add it to any authenticator app) and
an LP login. Set `DEMO_PASSWORD` to use your own password for both instead of random ones (dev
only), and `DEMO_SLUG` to create more than one demo org.

To create a real organization and its first admin (self-service signup is off unless
`ALLOW_SIGNUP=true`):

```sh
pnpm create-admin --email you@example.com --name "Your Name" --org "Example Capital" --slug example
```

The password comes from `ADMIN_PASSWORD`, or a random one is printed once.

Uploads are checked to be PDFs. To also scan them for viruses with ClamAV, run
`pnpm services:scan` and set `CLAMAV_HOST=localhost` in `.env`.

### Deploying

To run it for real (Docker images, managed Postgres, R2, SMTP, TLS, first admin, backups), see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### File storage in production

Development stores files on local disk (`.data/objects`). In production, set the `S3_*`
variables in `.env.example` to use any S3-compatible service. With Cloudflare R2:

1. Create a private bucket (no public access) and an R2 API token with Object Read & Write
   on that bucket only.
2. Set `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_REGION=auto`,
   `S3_BUCKET`, and the token's access key ID and secret as `S3_ACCESS_KEY` and `S3_SECRET_KEY`.
3. Add a lifecycle rule that deletes objects with the prefix `exports/` after 7 days. Background
   exports stop being downloadable after 7 days; the rule removes the files themselves.
4. Browsers upload documents straight to the bucket with signed URLs, so add a CORS rule that
   allows `PUT` with the `Content-Type` header from your web app's origin.

Tests run against a separate database (`open_syndicator_test`, created by the compose init script):

```sh
pnpm test        # all packages
pnpm lint && pnpm typecheck
```

See [CONTRIBUTING.md](CONTRIBUTING.md), the [roadmap](docs/ROADMAP.md), the open questions in [docs/QUESTIONS.md](docs/QUESTIONS.md) and deferred work in [docs/FUTURE_TASKS.md](docs/FUTURE_TASKS.md).

## License

[GNU AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md). Commercial licenses
are available from the project steward, Trevor Ewen.
