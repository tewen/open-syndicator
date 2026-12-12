# Roadmap

open-syndicator is an open-source platform for real estate syndicators and private fund GPs. One
investor record feeds every workflow: CRM, deal rooms, subscriptions with e-sign, cap table,
capital calls, waterfall distributions, documents and K-1s, and an LP portal. It is mobile-first
for GPs as well as LPs.

## Principles

- **Your data is yours.** Full CSV/XLSX export and an open API from day one; importers for
  migrating in.
- **Money math you can audit.** A tested waterfall engine with worked examples, exact-cent
  rounding, and an immutable, hash-chained audit log.
- **Secure by default.** Mandatory MFA for GP staff (TOTP and passkeys, no SMS), step-up
  re-authentication for money movement and exports, field-level encryption for tax IDs, and bank
  account numbers held only by a tokenizing provider.
- **Self-hostable.** `docker compose up` runs the whole stack.

Status key: ✅ built in the proof of concept · 🟡 partly built · ⬜ not started.

## Phase 0: Foundation ✅

| Epic | Scope                                                                                        |
| ---- | -------------------------------------------------------------------------------------------- |
| E0.1 | Monorepo, CI: lint, typecheck, unit and e2e tests, SAST, dependency and secret scanning      |
| E0.2 | Organizations, memberships, Postgres row-level security, cross-tenant isolation test         |
| E0.3 | Password, TOTP, passkeys, sessions, step-up re-authentication                                |
| E0.4 | Central deny-by-default policy module, role matrix tests, append-only hash-chained audit log |
| E0.5 | Mobile-first design system (table-to-card, bottom sheet, form stepper), accessibility checks |

## Phase 1: Proof of concept

| Epic | Feature                                                                                            | Status |
| ---- | -------------------------------------------------------------------------------------------------- | ------ |
| E1.1 | Contacts and investing entities (incl. IRA/SDIRA), encrypted tax IDs, CSV import                   | ✅     |
| E1.2 | Funds, equity classes, cap table                                                                   | ✅     |
| E1.3 | Deal rooms with 506(b) gating, soft commitments                                                    | ✅     |
| E1.4 | Subscriptions with e-sign; accreditation self-certification and the 506(c) minimum-investment path | ✅     |
| E1.5 | Capital calls and manual funding                                                                   | ✅     |
| E1.6 | Waterfall engine                                                                                   | ✅     |
| E1.7 | Distribution runs with dual control; NACHA and positive-pay export                                 | ✅     |
| E1.8 | Document vault; bulk K-1 upload with auto-matching and a review queue                              | ✅     |
| E1.9 | LP portal (holdings, metrics, transactions, documents); investor updates                           | ✅     |
| —    | Reports: cap table, commitments, contributions, distributions, investor list, CPA tax package      | ✅     |
| —    | GP dashboard and Settings screens                                                                  | ⬜     |

## Phase 2: Parity (in order)

1. Provider ACH, inbound and outbound, with bank tokenization.
2. KYC/AML screening and third-party accreditation verification.
3. SAML/OIDC single sign-on for GP staff.
4. Generated statements and notices (capital account statements, call and distribution notices).
5. One LP login across sponsors, with a unified tax center.
6. LP self-service profile and payment instructions, with bank-change controls.
7. Public REST API (OpenAPI, scoped keys, idempotency keys) and signed webhooks.
8. Branding and custom domains with DNS verification and automatic TLS.
9. Per-investor deductions and withholding.
10. Data room analytics and per-viewer watermarking.

Also P1: lead capture forms and a prospect pipeline, NDA gating, and conditional subscription
questions by entity type.

## Phase 3: Differentiators (in order)

1. MCP server: read-only, permission-scoped tools.
2. Co-sponsors: separate branded portals on a shared raise.
3. Investor position transfers with effective-date proration.
4. Configurable analytics dashboards.
5. AI-assisted subscription document extraction and update drafting.
6. Open-end funds, NAV accounting, parallel funds and blockers.
7. Helm chart.
8. SOC 2 Type I for the hosted offering.

Out of scope: fund administration services and DDQ automation.

## Worked examples

The finance engine is specified by worked examples, each of which is a unit test:

- **W1–W2:** simple and compounding preferred return.
- **W3:** a full tiered waterfall with GP catch-up.
- **W4:** a multi-tier IRR promote.
- **W5:** pro-rata allocation within a class.
- **W6:** largest-remainder rounding.
- **C1–C2:** capital call allocation.
- **O1:** project ownership.
- **M1–M3:** IRR, equity multiple, DPI/RVPI/TVPI.

Rules: compute in arbitrary-precision decimal; round only at the final per-investor allocation,
to cents, by the largest remainder method; break ties by earliest effective date, then lowest
position ID; outputs always sum exactly to the input.

## Non-functional targets

**Security**

- Row-level security on every tenant table, enforced by a CI test.
- Envelope encryption (AES-256-GCM) for tax IDs; only the last four digits and an HMAC are
  indexed.
- Bank account numbers are tokenized by a provider and never stored, following Nacha's
  account-number security rule.
- Documents in private storage behind signed URLs that expire in 5 minutes or less.
- HttpOnly, Secure, SameSite cookies. GP sessions: 30-minute idle timeout, 12-hour absolute
  limit.
- Rate limits on login, public forms and API keys.
- Target OWASP ASVS 5.0 Level 2, with Level 3 controls for payments and authentication.

**Performance**

- API p95 under 300ms for reads and 800ms for writes.
- Mobile web on a mid-range Android phone over 4G: LCP under 2.5s, INP under 200ms, CLS
  under 0.1.
- Under 200KB of JavaScript per route, gzipped.
- Keyset pagination for large lists.
- Background jobs for K-1 matching, PDFs, large distributions, bulk email, imports and large
  exports.

**Mobile and accessibility**

- Every screen is mobile-first and tested at 360, 390, 768, 1024 and 1440px.
- Touch targets are 44px.
- Installable PWA that caches only the app shell; financial data and documents are never cached
  offline.
- WCAG 2.2 AA, with zero serious axe violations.

## Regulatory design considerations (not legal advice)

- **Reg D 506(b):** no general solicitation, so deal rooms are login-only and need GP approval,
  the start of each prospect relationship is recorded, and non-accredited (sophisticated)
  investors can be flagged.
- **Reg D 506(c):** public pages are allowed, but accreditation must be verified. Supported paths
  are an approved verification method, or the SEC staff minimum-investment path from March 12,
  2025: $200,000 for natural persons or $1,000,000 for entities, plus written representations.
- **KYC/AML:** OFAC sanctions screening applies regardless, so it is built as a pluggable
  provider module.
- **ACH:** capture and retain authorizations; the payment provider is the originator of record.
- **E-signature (ESIGN/UETA):** record consent, intent, attribution, integrity (hash) and
  retention, and give signers a copy.
- **K-1 delivery:** record each LP's consent to electronic delivery and keep a paper-fallback
  flag.
- **Retention:** keep subscription, accreditation, KYC and payment records for a configurable
  period (commonly 5 to 7 years), with legal hold.

## Clean-room policy

See [CONTRIBUTING.md](../CONTRIBUTING.md#clean-room-policy).
