# open-syndicator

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
| `apps/web`         | Next.js web app and PWA (GP admin and LP portal)                    |
| `apps/api`         | Fastify API with OpenAPI                                           |
| `apps/worker`      | Background jobs (pg-boss)                                          |
| `packages/finance` | Waterfall, pref, capital call, ownership and IRR math (decimal.js) |
| `packages/nacha`   | NACHA ACH file, positive-pay and payment register exports          |
| `packages/db`      | Drizzle schema, SQL migrations and RLS policies                    |

## Development

Requires Node 24, pnpm (via corepack) and Docker.

```sh
corepack enable pnpm
pnpm install
pnpm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[GNU AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md). Commercial licenses
are available from the project steward.
