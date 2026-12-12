# Open questions for the maintainer

Questions that came up while building the POC. Each one has the **default I went with** so work
could continue; answer or override any of them and I'll adjust.

## Licensing and legal

1. **CLA steward entity.** `CLA.md` uses the placeholder `[PROJECT STEWARD]`. Which legal entity
   (or individual) should hold contributor grants and offer commercial licenses?
   _Default: placeholder left in place; CLA marked DRAFT._
2. **CLA review.** The CLA is my draft, modeled on the Apache ICLA structure, with an explicit
   grant to relicense under commercial terms. Do you want counsel to review it before the repo
   goes public, and do you also want a Corporate CLA?
   _Default: individual CLA only, marked DRAFT._
3. **CLA bot.** I wired up `contributor-assistant/github-action` (signatures stored on a
   `cla-signatures` branch). OK, or would you prefer the hosted cla-assistant.io app or a DCO?
4. **PROJECT_PLAN.pdf.** I added it to `.gitignore` rather than committing it, because it names
   competitors and quotes their reviews and pricing. Should it (or a scrubbed version) live in the
   repo?
5. **Copyright headers.** Do you want an SPDX header (`// SPDX-License-Identifier: AGPL-3.0-only`)
   in every source file? _Default: no per-file headers yet; license is declared in package.json._

## Product and naming

6. **Product name.** Is "open-syndicator" the product name too, or just the repo name?
7. **Package scope.** Internal workspace packages are named `@os/*`. Will anything be published to
   npm (would need a real scope)? _Default: private, unpublished._

## Stack (spec §7 option A)

8. **ORM.** The spec allows Drizzle or Prisma. _Default: Drizzle_, because RLS, `SET LOCAL`,
   partitioning and append-only grants need plain SQL migrations, which Drizzle handles cleanly.
9. **API framework.** Fastify or NestJS. _Default: Fastify_ (lighter, first-class OpenAPI via
   schemas).
10. **Node/TypeScript versions.** Node 24, TypeScript 6.0 (TypeScript 7 isn't supported by
    typescript-eslint yet).

## Finance engine

11. **IRR hurdle solving.** The spec says to solve tier boundaries by bisection with a $0.01
    tolerance. At a fixed hurdle rate, NPV is linear in the final cash flow, so I solve it exactly
    in closed form (`X = −Σ CF_k·(1+r)^t_k`). That's at least as accurate. OK?
12. **Pro-rata ROC.** In `pro_rata` mode, return of capital is split by contributed capital, so
    an investor who already had capital returned can receive more than their remaining capital.
    `individual` mode caps each investor at their own need. Which default do you want for new
    plans? _Default: `pro_rata` (matches spec W5); the UI will recommend `individual` for ROC and
    pref._
13. **Catch-up base.** The catch-up computes the GP's target share over cumulative LP profit
    (pref + profit tiers, this run plus history) and GP promote (history passed in). Management
    fees are excluded. Correct for your deals?
14. **Compounding anchor.** Compounding dates are anniversaries of the accrual start (the first
    contribution or the tier's start-date override), not calendar quarter or year ends. Should
    calendar-period compounding be an option?
15. **Rounding tie-break across tiers.** Every line item (position × tier) is rounded together with
    the largest remainder method, so line items sum to the total exactly. A position's total can
    therefore differ by a cent from rounding its own exact total. Acceptable?

## NACHA / payments

16. **Bank-specific NACHA options.** The generator follows the general NACHA layout. Banks vary
    on: immediate origin format (leading blank + routing vs `1`+EIN), whether non-ASCII names
    should be transliterated (we currently reject them, e.g. "José"), and per-batch vs file-wide
    trace numbering (file-wide today). Do you have a target bank whose spec we should match?
17. **Positive-pay layout.** Positive-pay CSV formats differ by bank; we emit a generic layout with
    a Y/N void flag. Which bank formats matter first?

## Repo access (blocking push)

18. **GitHub `workflow` scope.** Pushing the branch failed: the GitHub token used here can't
    create `.github/workflows/*` files without the `workflow` scope. To fix, run
    `gh auth refresh -h github.com -s workflow`, and I'll push. Until then all work is committed
    locally on `feat/poc-phase-0-1`.

## Auth

19. **Step-up factor.** Step-up re-authentication (payments, bank changes, exports) accepts either a
    fresh TOTP code or the account password, and a passkey assertion also counts. Should password
    alone be enough for money movement, or should we require a second factor?
    _Default: either is accepted._
20. **Self-serve signup.** `POST /auth/signup` lets anyone create a GP organization. Is that right
    for self-hosted installs, or should the first admin be created by CLI and signup be disabled?
    _Default: open signup; we can add an `ALLOW_SIGNUP` flag._
21. **LP session idle timeout.** The spec gives 30 minutes for GP sessions. I used 60 minutes for
    LP-only users (12-hour absolute limit for both). OK?

## Capital and distributions

22. **Prior GP promote.** A new distribution feeds the GP's promote from earlier confirmed
    distributions of the same fund into the catch-up calculation, so the GP is never caught up
    twice. Promote earned before the platform (imported history) needs to be entered in the
    request (`priorGpProfitCents`) or imported. Should imports carry a GP promote ledger?
23. **When ledger entries are written.** Investor ledger entries (return of capital, pref paid,
    profit) are written when a line is marked paid, not when the distribution is confirmed. So a
    confirmed-but-unpaid distribution doesn't reduce capital in the next waterfall run. Is that
    the behavior you want, or should confirmation count?
24. **NACHA originator settings.** The NACHA export takes ODFI and company IDs in the request
    body. Should they be stored per organization (migration 0005 adds `nacha_settings_json`, which
    is unused so far)?
25. **Dual control default.** `dual_control_distributions` defaults to **on** for every org: a
    distribution must be authorized by a different admin than the one who created or confirmed
    it. Single-admin shops will need to turn it off. Is on the right default?
26. **E-sign provider.** The POC signs a canonical JSON document (hash-bound) in-house. Do you want
    PDF rendering next (pdf-lib, in-house), or integration with an open-source signing service
    behind the same interface?

## Documents, worker, web

27. **Malware scanning.** The default scanner only checks that a file starts with a PDF header; it
    is not a virus scanner. Should the next step be a ClamAV sidecar (docker compose), or a hosted
    scanner from your storage provider?
28. **Worker database role.** The worker uses the same RLS-bound `os_app` role as the API. It finds
    due work through definer functions that return only (org, id) pairs. Production could use a
    separate `os_worker` role. Do you want that now?
29. **pg-boss schema.** pg-boss creates its own schema, so it connects with the owner URL
    (`PGBOSS_DATABASE_URL`, falling back to `DATABASE_OWNER_URL`). Is that acceptable, or should
    the schema be created by migration and pg-boss run as a narrower role?
30. **Web JS budget.** Next 16 plus React 19 cost about 173KB gzipped before any app code. The
    largest route is at about 195KB of the 200KB budget. Should the budget be raised for the GP app
    (keeping 200KB for LP routes), or should we split differently?
31. **Branding source.** Tenant branding (color, logo) is read from `/me` on the client, so the
    default color shows briefly on first paint. Server-side branding by subdomain fixes this. Do
    you want per-tenant subdomains in the POC?
32. **Playwright browsers.** The chromium projects ran against installed Chrome
    (`PW_CHROMIUM_CHANNEL=chrome`). WebKit isn't installed locally. CI will install both. Fine to
    rely on CI for WebKit?

## Import

33. **Existing contacts on import.** A contacts CSV row whose email already exists is counted as
    "existing" and left unchanged (no overwrite). Do you want an "update existing" option, with a
    per-field diff in the dry run?
34. ~~Import formats~~ **Answered by the plan:** DATA-01 includes historical contributions and
    distributions. Added a `ledger` import kind that posts history onto positions that already
    exist, and rollback restores their cached balances.

## Reports

35. **Tax package contents.** The CPA package is a ZIP holding an investor summary (CSV + XLSX:
    entity, type, tax ID, address, commitment, contributions, return of capital, pref and profit
    for the year, net contributed capital at year end), the year's contribution and distribution
    activity, and the published K-1s. Full tax IDs require step-up plus the tax ID reveal
    permission and are audited. What else does your CPA expect, e.g. a capital account roll-forward
    with allocated income or loss (which needs accounting data we don't hold)?
36. **Export retention.** Background export files expire after 7 days. The storage lifecycle rule
    that deletes them must be configured on the bucket. Is 7 days right?

## Known gaps (not blocking; my planned next steps unless you redirect)

37. **API naming consistency.** Several responses still return snake_case fields (funds list,
    waterfall plans, K-1 batch detail, import history, update recipients, offering pipeline,
    report jobs) while the rest are camelCase. The web client handles both. Plan: normalize to
    camelCase in one pass across the API and the web client together.
38. **Still to build:** the GP dashboard (`/app` shows placeholder tiles) and Settings, which will
    hold members and roles, dual control, document review, NACHA originator settings and
    branding. Smaller items: unfunded amounts on capital call lines, pagination for documents and
    calls, a tag list for audience pickers, and entity name search for K-1 assignment.
39. **Local object storage.** MinIO's images could no longer be pulled, so local dev now uses a
    disk store (`.data/objects`) with signed URLs served by dev-only API routes. Production
    needs `S3_*` set (AWS S3 or any S3-compatible service). Do you have a preferred provider?
