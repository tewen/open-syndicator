# Contributing to open-syndicator

Thanks for helping. A few rules keep the project legally clean and the money math trustworthy.

## License and CLA

open-syndicator is licensed under the [GNU AGPL-3.0](LICENSE). Before we can merge your first pull
request you must sign the [Contributor License Agreement](CLA.md). The CLA bot will prompt you on
the PR. The CLA lets the project steward also offer the code under commercial terms, which funds
development of the open-source version.

Every source file starts with `// SPDX-License-Identifier: AGPL-3.0-only`. `pnpm lint` checks this;
`pnpm license:fix` adds the header to new files.

## Clean-room policy

We build from public descriptions of functionality and from domain knowledge (operating agreements,
Regulation D, NACHA rules, tax practice). Do **not** contribute anything derived from another
product's source code, UI screenshots, help-article text, templates or document forms. Don't use
other vendors' trademarks in product names, identifiers or copy beyond fair nominative comparison.
Record notable design decisions and their public sources in `docs/decisions/`.

## Development

```sh
corepack enable pnpm
pnpm install
docker compose up -d        # postgres, mailpit
pnpm db:migrate
pnpm dev
```

Before opening a PR, run `pnpm lint && pnpm typecheck && pnpm test`.

## Ground rules for code

- **Money** is integer cents (`bigint` in TypeScript, `BIGINT` in Postgres). Rates are decimal
  strings / `NUMERIC(12,8)`. Never use JavaScript floats for money. Use `@os/finance`.
- **Rounding** happens once, at the final per-investor allocation, with the largest remainder
  method. Allocations must always sum exactly to their input.
- **Tenancy**: every tenant table has `organization_id` and a forced RLS policy. The CI test fails
  if a table doesn't.
- **Authorization** lives in one server-side policy module. Deny by default. Never trust a
  resource ID without an ownership check.
- **Audit**: every mutation writes exactly one audit entry in the same transaction.
- **Sensitive data**: tax IDs are field-encrypted; only `last4` and an HMAC are indexed. Raw bank
  account numbers are never stored.
- **Mobile first**: every screen must work at 360px wide.

## Commit and PR conventions

Small, focused PRs with tests. Reference the spec ID (e.g. `DIST-01`) in the PR description when
relevant. All changes go through PR review.
