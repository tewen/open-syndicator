# Open questions for the maintainer

Questions that came up while building the POC. Each one has the **default I went with** so work
could continue; answer or override any of them and I'll adjust.

## Licensing and legal

1. ~~CLA steward~~ **Answered:** Trevor Ewen, personally. `CLA.md` names him and lets the
   rights pass to a successor or assignee.
2. ~~CLA review~~ **Answered:** not yet. Tracked in `docs/FUTURE_TASKS.md`, along with a
   Corporate CLA.
3. ~~CLA bot~~ **Answered:** keep the GitHub Action.
4. ~~PROJECT_PLAN.pdf~~ **Answered:** the PDF stays out of the repo; a version without competitor
   material is in `docs/ROADMAP.md`.
5. ~~Copyright headers~~ **Answered:** every source file starts with an SPDX header, checked by
   `pnpm lint` (`pnpm license:fix` adds it).

## Product and naming

6. ~~Product name~~ **Answered:** the product is branded "Open Syndicator"; `open-syndicator`
   stays as the repo and package name.
7. ~~Package scope~~ **Answered:** nothing is published to npm; `@os/*` stays private.

## Stack (spec §7 option A)

8. ~~ORM~~ **Answered:** keep Drizzle.
9. ~~API framework~~ **Answered:** keep Fastify.
10. ~~Node/TypeScript versions~~ **Answered:** keep Node 24 and TypeScript 6.0.

## Finance engine

11. ~~IRR hurdle solving~~ **Answered:** keep the exact closed-form solution.
12. ~~Pro-rata ROC~~ **Answered:** new plans default to `individual` for return of capital and
    preferred return, and `pro_rata` for every other tier. The API fills this in when a tier is
    saved without a mode, and the plan editor shows it. Plans saved earlier keep pro rata.
13. ~~Catch-up base~~ **Answered:** correct as built (cumulative LP profit plus prior GP promote;
    management fees excluded).
14. ~~Compounding anchor~~ **Answered:** anniversaries stay the default. Preferred return tiers
    can now compound at calendar month, quarter or year ends (`compoundingAnchor: "calendar"`),
    selectable in the plan editor.
15. ~~Rounding tie-break~~ **Answered:** acceptable.

## NACHA / payments

16. ~~Bank-specific NACHA options~~ **Answered:** keep the generic NACHA layout for now.
17. ~~Positive-pay layout~~ **Answered:** keep the generic CSV.

## Repo access (blocking push)

18. ~~GitHub `workflow` scope~~ **Resolved:** the branch is pushed.

## Auth

19. ~~Step-up factor~~ **Answered:** money movement and bank changes (authorizing distributions,
    payment exports, bank accounts, wire instructions, LP bank details) need a step-up with an
    authenticator code or passkey (`step_up_mfa_required`). A password step-up still covers report
    and audit exports. LPs without a second factor are sent to set one up first.
20. ~~Self-serve signup~~ **Answered:** `ALLOW_SIGNUP` (default off). The super admin
    (`SUPER_ADMIN_USERNAME`/`SUPER_ADMIN_PASSWORD`) creates organizations and their first admins at
    `/admin`; `pnpm create-admin` does the same from the command line.
21. ~~LP session idle timeout~~ **Answered:** keep 60 minutes for LPs, 30 for GPs, 12 hours
    absolute.

## Capital and distributions

22. ~~Prior GP promote~~ **Answered:** the ledger import accepts `gp_promote` rows (fund, date,
    amount). They're stored per fund and counted by the catch-up together with promote from
    earlier distributions; rolling back the import removes them.
23. ~~When ledger entries are written~~ **Answered:** keep: balances change when a line is marked
    paid.
24. ~~NACHA originator settings~~ **Answered:** saved per organization (`GET/PUT
/v1/settings/nacha`, a bank change: second-factor step-up, audited). The export uses them,
    and the export dialog prefills them and offers to save new or changed details.
25. ~~Dual control default~~ **Answered:** keep on by default.
26. ~~E-sign provider~~ **Answered:** generate subscription PDFs in-house next. An external signing
    service is tracked in `docs/FUTURE_TASKS.md`.

## Documents, worker, web

27. ~~Malware scanning~~ **Answered:** ClamAV. Set `CLAMAV_HOST` to scan uploads and K-1 files
    after the PDF header check; `docker compose --profile scan up -d` runs it locally. Scan
    errors fail closed (the file can't be published). K-1 files that fail are rejected and not
    stored.
28. ~~Worker database role~~ **Answered:** keep `os_app` for now; tracked in
    `docs/FUTURE_TASKS.md` for production hardening.
29. ~~pg-boss schema~~ **Answered:** keep for now; tracked in `docs/FUTURE_TASKS.md`.
30. ~~Web JS budget~~ **Answered:** 300KB gzipped for GP app routes, 200KB for investor-facing
    routes. `pnpm --filter @os/web check:bundle` enforces it after a build, and CI runs it.
31. ~~Branding source~~ **Answered:** no per-tenant subdomains in the POC; tracked in
    `docs/FUTURE_TASKS.md`.
32. ~~Playwright browsers~~ **Answered:** rely on CI for WebKit.

## Import

33. ~~Existing contacts on import~~ **Answered:** added an "Update existing contacts" option for
    contact imports. The dry run lists every field that would change. Blank cells never clear a
    value, and tags are added rather than replaced. Rollback restores the old values, except
    fields edited since the import.
34. ~~Import formats~~ **Answered by the plan:** DATA-01 includes historical contributions and
    distributions. Added a `ledger` import kind that posts history onto positions that already
    exist, and rollback restores their cached balances.

## Reports

35. ~~Tax package contents~~ **Answered:** fine as is for now.
36. ~~Export retention~~ **Answered:** keep 7 days. Exports are stored under `exports/` so one
    bucket lifecycle rule can delete them (see README).

## Known gaps (not blocking; my planned next steps unless you redirect)

37. ~~API naming consistency~~ **Done:** every response is camelCase. Routes that return
    database rows pass them through `camelRow`/`camelRows` (`apps/api/src/lib/case.ts`), and the
    API test client fails any response with a snake_case key, except objects keyed by data
    (audit `diffs`, import change `fields`).
38. ~~Still to build~~ **Done:** the GP dashboard (`/app`: totals, items needing attention with
    links, recent activity) and Settings (organization and branding, team, safeguards, ACH bank
    file details). Smaller items still open: unfunded amounts on capital call lines, pagination
    for documents and calls, a tag list for audience pickers, entity name search for K-1
    assignment, and a countersign screen for subscriptions.
39. ~~Production object storage~~ **Answered:** Cloudflare R2 to start. The S3 client works with
    it as is; README and `.env.example` document the setup (private bucket, scoped token,
    `S3_REGION=auto`, the `exports/` lifecycle rule and CORS for signed uploads).
40. ~~Investor bank accounts for ACH~~ **Answered:** don't keep them on file; investors confirm
    their bank details for each distribution. The GP confirms a distribution, clicks "Request
    bank details" (investors paid by ACH are emailed a portal link), and each investing entity
    enters its account once per distribution, with a second factor. The account number is
    encrypted for that distribution only and erased when the payment is marked paid, the
    distribution ends, or 30 days pass (hourly worker sweep). A keyed fingerprint is kept so the
    next confirmation shows "same as last time" or "changed"; a new or changed account waits 24
    hours, and every owner and signer is emailed. The GP can also enter details an investor gave
    them directly. The earlier token vault (`bank_account_refs`) is no longer used.
