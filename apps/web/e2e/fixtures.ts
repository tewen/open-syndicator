// SPDX-License-Identifier: AGPL-3.0-only
import type { Page, Route } from "@playwright/test";

/** Fixture IDs (UUID-shaped like the API's). */
export const ID = {
  fund: "11111111-1111-4111-8111-111111111111",
  fund2: "11111111-1111-4111-8111-222222222222",
  classA: "22222222-2222-4222-8222-111111111111",
  classB: "22222222-2222-4222-8222-222222222222",
  call: "33333333-3333-4333-8333-333333333333",
  plan: "44444444-4444-4444-8444-444444444444",
  dist: "55555555-5555-4555-8555-555555555555",
  doc: "66666666-6666-4666-8666-666666666666",
  k1: "77777777-7777-4777-8777-777777777777",
  update: "88888888-8888-4888-8888-888888888888",
  draftUpdate: "88888888-8888-4888-8888-999999999999",
  offering: "99999999-9999-4999-8999-999999999999",
  entity1: "aaaaaaaa-aaaa-4aaa-8aaa-111111111111",
  entity2: "aaaaaaaa-aaaa-4aaa-8aaa-222222222222",
  entity3: "aaaaaaaa-aaaa-4aaa-8aaa-333333333333",
  job: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  batch: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const funds = [
  {
    id: ID.fund,
    name: "Riverside Apartments LLC",
    structure: "syndication",
    currency: "USD",
    closeDate: "2025-06-30",
    createdAt: "2025-01-02T10:00:00Z",
  },
  {
    id: ID.fund2,
    name: "Harbor Industrial Fund I",
    structure: "fund",
    currency: "USD",
    closeDate: null,
    createdAt: "2025-02-02T10:00:00Z",
  },
];

const positions = [
  {
    id: "p1",
    classId: ID.classA,
    entityId: ID.entity1,
    legalName: "Morgan Family Trust",
    units: "100",
    commitmentCents: "10000000",
    contributedCents: "7500000",
    unfundedCents: "2500000",
    effectiveDate: "2025-03-01",
    classShare: "0.5",
    projectPct: "0.35",
    projectPctDisplay: "35.00%",
  },
  {
    id: "p2",
    classId: ID.classA,
    entityId: ID.entity2,
    legalName: "Chen Holdings LLC",
    units: "100",
    commitmentCents: "10000000",
    contributedCents: "10000000",
    unfundedCents: "0",
    effectiveDate: "2025-03-01",
    classShare: "0.5",
    projectPct: "0.35",
    projectPctDisplay: "35.00%",
  },
  {
    id: "p3",
    classId: ID.classB,
    entityId: ID.entity3,
    legalName: "Priya Raman IRA",
    units: "50",
    commitmentCents: "5000000",
    contributedCents: "2500000",
    unfundedCents: "2500000",
    effectiveDate: "2025-04-15",
    classShare: "1",
    projectPct: "0.3",
    projectPctDisplay: "30.00%",
  },
];

const capTable = {
  fund: { id: ID.fund, name: "Riverside Apartments LLC" },
  classes: [
    { id: ID.classA, name: "Class A", classOwnershipPct: "0.7", unitPriceCents: "100000" },
    { id: ID.classB, name: "Class B", classOwnershipPct: "0.3", unitPriceCents: "100000" },
  ],
  positions,
  totals: { commitmentCents: "25000000", contributedCents: "20000000", unfundedCents: "5000000" },
  reconciles: true,
};

const call = {
  id: ID.call,
  fundId: ID.fund,
  mode: "pct_of_unfunded",
  pct: "0.25",
  totalCents: "1250000",
  paidCents: "625000",
  dueDate: "2026-12-31",
  status: "active",
  activatedQuietly: false,
  lines: [
    {
      id: "l1",
      positionId: "p1",
      legalName: "Morgan Family Trust",
      amountCents: "625000",
      paidCents: "625000",
      status: "paid",
    },
    {
      id: "l2",
      positionId: "p3",
      legalName: "Priya Raman IRA",
      amountCents: "625000",
      paidCents: "0",
      status: "unpaid",
    },
  ],
  payments: [
    {
      id: "pay1",
      lineId: "l1",
      amountCents: "625000",
      method: "ach",
      reference: null,
      receivedOn: "2026-12-10",
      status: "success",
      returnCode: null,
      failureReason: null,
      returnedOn: null,
    },
  ],
};

const plan = {
  id: ID.plan,
  version: 2,
  name: "Standard 8% pref, 70/30",
  tiers: [
    { id: "roc", type: "return_of_capital", classes: [ID.classA, ID.classB] },
    {
      id: "pref",
      type: "preferred_return",
      classes: [ID.classA, ID.classB],
      rate: "0.08",
      compounding: "annual",
    },
    { id: "split", type: "split", classes: [ID.classA, ID.classB], gpShare: "0.3" },
  ],
  usedAt: "2026-06-30T12:00:00Z",
  createdAt: "2026-01-10T12:00:00Z",
};

const dist = {
  id: ID.dist,
  fundId: ID.fund,
  planId: ID.plan,
  date: "2026-09-30",
  totalCents: "10000000",
  status: "confirmed",
  classification: "capital_event",
  linesTotalCents: "10000000",
  byTier: {
    roc: { lpCents: "5000000", gpCents: "0" },
    pref: { lpCents: "1600000", gpCents: "0" },
    split: { lpCents: "2380000", gpCents: "1020000" },
  },
  lines: [
    {
      id: "d1",
      positionId: "p1",
      participant: "lp",
      legalName: "Morgan Family Trust",
      tierId: "roc",
      kind: "return_of_capital",
      amountCents: "2500000",
      deductionCents: "0",
      netCents: "2500000",
      overrideReason: null,
      paymentStatus: "unpaid",
      entityId: null,
    },
    {
      id: "d2",
      positionId: "p2",
      participant: "lp",
      legalName: "Chen Holdings LLC",
      tierId: "roc",
      kind: "return_of_capital",
      amountCents: "2500000",
      deductionCents: "0",
      netCents: "2500000",
      overrideReason: null,
      paymentStatus: "unpaid",
      entityId: null,
    },
    {
      id: "d3",
      positionId: "p1",
      participant: "lp",
      legalName: "Morgan Family Trust",
      tierId: "pref",
      kind: "pref_paid",
      amountCents: "1600000",
      deductionCents: "0",
      netCents: "1600000",
      overrideReason: null,
      paymentStatus: "unpaid",
      entityId: null,
    },
    {
      id: "d4",
      positionId: "p1",
      participant: "lp",
      legalName: "Morgan Family Trust",
      tierId: "split",
      kind: "profit",
      amountCents: "2380000",
      deductionCents: "120000",
      netCents: "2260000",
      overrideReason: null,
      paymentStatus: "unpaid",
      entityId: null,
    },
    {
      id: "d5",
      positionId: null,
      participant: "gp",
      legalName: "Sponsor",
      tierId: "split",
      kind: "promote",
      amountCents: "1020000",
      deductionCents: "0",
      netCents: "1020000",
      overrideReason: null,
      paymentStatus: null,
      entityId: null,
    },
  ],
  bankDetailsRequestedAt: "2026-10-01T15:00:00Z",
  bankDetails: [
    {
      entityId: ID.entity1,
      legalName: "Morgan Family Trust",
      distributionMethod: "ach",
      unpaidCents: "6360000",
      state: "confirmed",
      routingNumber: "021000021",
      accountLast4: "6789",
      accountType: "checking",
      matchesPrevious: false,
      confirmedAs: "investor",
      confirmedAt: "2026-10-02T15:00:00Z",
      usableAfter: "2099-10-03T15:00:00Z",
    },
    {
      entityId: ID.entity2,
      legalName: "Chen Holdings LLC",
      distributionMethod: "ach",
      unpaidCents: "2500000",
      state: "needed",
      routingNumber: null,
      accountLast4: null,
      accountType: null,
      matchesPrevious: null,
      confirmedAs: null,
      confirmedAt: null,
      usableAfter: null,
    },
  ],
};

const doc = (id: string, title: string, category: string, extra: Record<string, unknown> = {}) => ({
  id,
  scope: "fund",
  scopeId: ID.fund,
  category,
  title,
  taxYear: null,
  contentType: "application/pdf",
  sizeBytes: "482133",
  sha256: "ab".repeat(32),
  scanStatus: "clean",
  reviewStatus: "approved",
  publishedAt: "2026-10-01T12:00:00Z",
  supersededBy: null,
  fundId: ID.fund,
  createdAt: "2026-09-30T12:00:00Z",
  ...extra,
});

const documents = [
  doc(ID.doc, "Q3 2026 investor report", "report"),
  doc("66666666-6666-4666-8666-000000000002", "Operating agreement", "legal", {
    publishedAt: null,
    reviewStatus: "pending",
  }),
  doc("66666666-6666-4666-8666-000000000003", "2025 Schedule K-1", "k1", { taxYear: 2025 }),
  doc("66666666-6666-4666-8666-000000000004", "2024 Schedule K-1", "k1", { taxYear: 2024 }),
];

const k1Item = (id: string, filename: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  filename,
  matchStatus: status,
  entityId: null,
  legalName: null,
  candidates: null,
  documentId: null,
  ...extra,
});

const k1 = {
  batch: {
    id: ID.k1,
    fundId: ID.fund,
    taxYear: 2025,
    formType: "k1",
    status: "review",
    progressDone: 3,
    progressTotal: 3,
    error: null,
  },
  matched: [
    k1Item("k-1", "morgan-family-trust.pdf", "matched", {
      entityId: ID.entity1,
      legalName: "Morgan Family Trust",
    }),
  ],
  ambiguous: [
    k1Item("k-2", "chen.pdf", "ambiguous", {
      candidates: [
        { entityId: ID.entity2, confidence: 0.82, reason: "name" },
        { entityId: ID.entity3, confidence: 0.4, reason: "filename" },
      ],
    }),
  ],
  unmatched: [k1Item("k-3", "scan_0042.pdf", "unmatched")],
  skipped: [],
};

const communications = [
  {
    id: ID.update,
    subject: "Q3 2026 update: lease-up ahead of plan",
    bodyMarkdown: "## Highlights\n\nOccupancy reached **94%**.",
    audience: { statuses: ["investor"] },
    isMarketing: false,
    cc: [],
    bcc: [],
    scheduledFor: "2026-10-05T14:00:00Z",
    sentAt: "2026-10-05T14:00:00Z",
    cancelledAt: null,
    status: "sent",
    createdAt: "2026-10-04T12:00:00Z",
    stats: { recipients: 42, opened: 30, clicked: 8 },
  },
  {
    id: ID.draftUpdate,
    subject: "Year-end tax timeline",
    bodyMarkdown: "Draft text",
    audience: { statuses: ["investor"] },
    isMarketing: false,
    cc: [],
    bcc: [],
    scheduledFor: null,
    sentAt: null,
    cancelledAt: null,
    status: "draft",
    createdAt: "2026-12-01T12:00:00Z",
  },
];

const offering = {
  id: ID.offering,
  fundId: ID.fund,
  slug: "riverside-apartments",
  name: "Riverside Apartments",
  summary: "A 120-unit value-add multifamily property.",
  bodyMarkdown: "## Business plan\n\nRenovate units over 24 months.",
  keyTerms: {},
  exemption: "506b",
  status: "published",
  minInvestmentCents: "5000000",
  targetRaiseCents: "800000000",
  softCommitLimitCents: null,
  visibility: {},
  stats: {
    softCommittedCents: "120000000",
    softCommitCount: 9,
    hardCommittedCents: "60000000",
    softConversionRate: "0.5",
  },
};

const lpHoldings = [
  {
    positionId: "p1",
    fundId: ID.fund,
    fundName: "Riverside Apartments LLC",
    className: "Class A",
    entityId: ID.entity1,
    entityName: "Morgan Family Trust",
    units: "100",
    commitmentCents: "10000000",
    contributedCents: "7500000",
    distributedCents: "1250000",
    navCents: "8400000",
    navAsOf: "2026-09-30",
    projectPct: "0.35",
  },
  {
    positionId: "p9",
    fundId: ID.fund2,
    fundName: "Harbor Industrial Fund I",
    className: "Class A",
    entityId: ID.entity1,
    entityName: "Morgan Family Trust",
    units: "25",
    commitmentCents: "2500000",
    contributedCents: "2500000",
    distributedCents: "0",
    navCents: null,
    navAsOf: null,
    projectPct: "0.0125",
  },
];

const lpCapitalCalls = [
  {
    id: "l1",
    fundName: "Riverside Apartments LLC",
    entityName: "Morgan Family Trust",
    dueDate: "2099-01-15",
    amountCents: "2500000",
    paidCents: "500000",
    outstandingCents: "2000000",
    paymentInstructions: {
      wire: {
        bankName: "First Example Bank",
        accountName: "Riverside Apartments LLC",
        routingNumber: "021000021",
        accountNumber: "5550001111",
      },
      check: { payableTo: "Riverside Apartments LLC", mailTo: "1 Main St\nSpringfield, IL 62701" },
      achEnabled: false,
    },
  },
];

/** GP dashboard: one item of each common kind, two funds, and recent activity. */
export const dashboard = {
  totals: {
    funds: 2,
    investors: 14,
    commitmentCents: "1250000000",
    contributedCents: "937500000",
    unfundedCents: "312500000",
    distributedCents: "84000000",
  },
  funds: [
    {
      id: ID.fund,
      name: "Riverside Apartments LLC",
      investors: 9,
      commitmentCents: "750000000",
      contributedCents: "562500000",
      unfundedCents: "187500000",
      distributedCents: "84000000",
    },
    {
      id: ID.fund2,
      name: "Harbor Industrial Fund I",
      investors: 6,
      commitmentCents: "500000000",
      contributedCents: "375000000",
      unfundedCents: "125000000",
      distributedCents: "0",
    },
  ],
  attention: {
    checked: ["capital_calls", "distributions", "subscriptions", "k1", "documents"],
    items: [
      {
        kind: "capital_call_overdue",
        key: `capital_call:${ID.call}`,
        tone: "danger",
        href: `/app/capital-calls/${ID.call}`,
        objectId: ID.call,
        fundId: ID.fund,
        fundName: "Riverside Apartments LLC",
        label: null,
        date: "2026-11-30",
        amountCents: "12500000",
        count: 2,
        taxYear: null,
        canAct: true,
        blockedReason: null,
      },
      {
        kind: "distribution_to_authorize",
        key: `distribution:${ID.dist}`,
        tone: "warning",
        href: `/app/distributions/${ID.dist}`,
        objectId: ID.dist,
        fundId: ID.fund,
        fundName: "Riverside Apartments LLC",
        label: null,
        date: "2026-12-15",
        amountCents: "21000000",
        count: null,
        taxYear: null,
        canAct: false,
        blockedReason: "dual_control",
      },
      {
        kind: "subscriptions_to_countersign",
        key: `subscriptions:${ID.offering}`,
        tone: "warning",
        href: `/app/offerings/${ID.offering}`,
        objectId: ID.offering,
        fundId: ID.fund2,
        fundName: "Harbor Industrial Fund I",
        label: "Harbor Industrial Fund I",
        date: null,
        amountCents: "15000000",
        count: 3,
        taxYear: null,
        canAct: true,
        blockedReason: null,
      },
      {
        kind: "k1_review",
        key: `k1_batch:${ID.k1}`,
        tone: "warning",
        href: `/app/documents/k1/${ID.k1}`,
        objectId: ID.k1,
        fundId: ID.fund,
        fundName: "Riverside Apartments LLC",
        label: null,
        date: null,
        amountCents: null,
        count: 1,
        taxYear: 2025,
        canAct: true,
        blockedReason: null,
      },
    ],
  },
  activity: [
    {
      seq: "42",
      at: "2026-12-12T16:30:00Z",
      actorName: "Alex Morgan",
      action: "state_change",
      objectType: "distribution",
      objectId: ID.dist,
      summary: "Confirmed a distribution",
      fundId: ID.fund,
      fundName: "Riverside Apartments LLC",
      href: `/app/distributions/${ID.dist}`,
    },
    {
      seq: "41",
      at: "2026-12-11T09:05:00Z",
      actorName: "Sam Rivera",
      action: "create",
      objectType: "payment",
      objectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      summary: "Recorded a payment",
      fundId: ID.fund,
      fundName: "Riverside Apartments LLC",
      href: `/app/funds/${ID.fund}`,
    },
    {
      seq: "40",
      at: "2026-12-10T12:00:00Z",
      actorName: "Alex Morgan",
      action: "create",
      objectType: "contact",
      objectId: ID.entity1,
      summary: "Created a contact",
      fundId: null,
      fundName: null,
      href: "/app/investors",
    },
  ],
};

const orgSettings = {
  id: "o1",
  name: "Example Capital Partners",
  slug: "example",
  branding: { primaryColor: "#1d5b85" as string | null, logoUrl: null as string | null },
  dualControlDistributions: true,
  requireDocumentReview: false,
  mfaRequired: true,
};

const team = {
  members: [
    {
      id: "m1",
      userId: "u1",
      email: "alex@example.com",
      displayName: "Alex Morgan",
      role: "gp_admin",
      createdAt: "2026-01-02T10:00:00Z",
      disabledAt: null,
      mfaEnrolled: true,
    },
    {
      id: "m2",
      userId: "u3",
      email: "sam@example.com",
      displayName: "Sam Ortiz",
      role: "gp_staff",
      createdAt: "2026-03-10T10:00:00Z",
      disabledAt: null,
      mfaEnrolled: false,
    },
  ],
  invitations: [
    {
      id: "i1",
      email: "pat@example.com",
      role: "gp_readonly",
      createdAt: "2026-12-01T10:00:00Z",
      expiresAt: "2026-12-15T10:00:00Z",
    },
  ],
};

/** Route every /api/v1 call used by the GP and LP screens to in-memory fixtures. */
export async function mockApi(
  page: Page,
): Promise<{ requests: Array<{ method: string; path: string; body: unknown }> }> {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, "");
    const method = req.method();
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = null;
    }
    requests.push({ method, path, body });
    const m = (re: RegExp) => re.exec(path);

    if (path.startsWith("/v1/contacts")) return route.fallback();
    if (path === "/v1/dashboard") return json(route, 200, dashboard);
    if (path === "/v1/funds" && method === "GET") return json(route, 200, { items: funds });
    if (m(/^\/v1\/funds\/[^/]+\/cap-table$/)) return json(route, 200, capTable);
    if (m(/^\/v1\/funds\/[^/]+\/capital-calls$/) && method === "GET")
      return json(route, 200, { items: [call] });
    if (m(/^\/v1\/capital-calls\/[^/]+$/) && method === "GET") return json(route, 200, { capitalCall: call });
    if (m(/^\/v1\/capital-calls\/[^/]+\/payments\/pay1\/return$/) && method === "POST")
      return json(route, 200, {
        capitalCall: {
          ...call,
          paidCents: "0",
          lines: call.lines.map((l) => ({ ...l, paidCents: "0", status: "unpaid" })),
          payments: [{ ...call.payments[0], status: "error", ...(body as object) }],
        },
      });
    if (m(/^\/v1\/offerings\/[^/]+\/funding-instructions$/) && method === "PUT")
      return json(route, 200, { ok: true, adminsNotified: 1 });
    if (path === "/v1/lp/capital-calls") return json(route, 200, { items: lpCapitalCalls });
    if (m(/^\/v1\/funds\/[^/]+\/waterfall-plans$/) && method === "GET")
      return json(route, 200, { items: [plan] });
    if (m(/^\/v1\/funds\/[^/]+\/distributions$/) && method === "GET")
      return json(route, 200, { items: [dist] });
    if (m(/^\/v1\/distributions\/[^/]+$/) && method === "GET")
      return json(route, 200, { distribution: dist });
    if (m(/^\/v1\/distributions\/[^/]+\/authorize$/)) {
      return json(route, 403, {
        error: { code: "dual_control_required", message: "Another admin must authorize" },
      });
    }
    if (path === "/v1/documents" && method === "GET") return json(route, 200, { items: documents });
    if (m(/^\/v1\/k1-batches\/[^/]+$/) && method === "GET") return json(route, 200, k1);
    if (path === "/v1/imports" && method === "GET") {
      return json(route, 200, {
        items: [
          {
            id: ID.batch,
            kind: "contacts",
            dryRun: false,
            status: "committed",
            summary: {
              rows: 12,
              create: { contacts: 12, entities: 0, positions: 0, ledger: 0 },
              existing: { contacts: 0, entities: 0 },
              errors: [],
              warnings: [],
            },
            rolledBackAt: null,
            createdAt: "2026-11-02T15:00:00Z",
          },
        ],
      });
    }
    if (path === "/v1/imports" && method === "POST") {
      const b = body as { dryRun: boolean };
      return json(route, 200, {
        batchId: ID.batch,
        status: b.dryRun ? "dry_run" : "committed",
        rows: 3,
        create: { contacts: 2, entities: 0, positions: 0, ledger: 0 },
        existing: { contacts: 1, entities: 0 },
        errors: [{ row: 3, field: "email", message: "Not a valid email address" }],
        warnings: ["Ignored columns: notes"],
      });
    }
    if (path === "/v1/reports/jobs") {
      return json(route, 200, {
        items: [
          {
            id: ID.job,
            kind: "investor_list",
            format: "xlsx",
            status: "done",
            rowCount: 6200,
            error: null,
            createdAt: "2026-12-01T09:00:00Z",
            finishedAt: "2026-12-01T09:01:00Z",
            expiresAt: "2026-12-08T09:01:00Z",
          },
        ],
      });
    }
    if (path === "/v1/communications" && method === "GET") return json(route, 200, { items: communications });
    const comm = m(/^\/v1\/communications\/([^/]+)$/);
    if (comm && method === "GET") {
      const c = communications.find((x) => x.id === comm[1]) ?? communications[0];
      return json(route, 200, {
        communication: c,
        recipients:
          c!.status === "sent"
            ? [
                {
                  contactId: "c1",
                  firstName: "Dana",
                  lastName: "Lee",
                  email: "dana@example.com",
                  deliveredAt: "2026-10-05T14:01:00Z",
                  openedAt: "2026-10-05T15:00:00Z",
                  openCount: 2,
                  clickedAt: null,
                  clickCount: 0,
                },
              ]
            : [],
      });
    }
    if (m(/^\/v1\/communications\/[^/]+$/) && method === "PATCH")
      return json(route, 200, { communication: communications[1] });
    if (m(/^\/v1\/communications\/[^/]+\/audience-preview$/))
      return json(route, 200, { count: 42, sample: ["dana@example.com", "sam@example.com"] });
    if (path === "/v1/offerings" && method === "GET") return json(route, 200, { items: [offering] });
    if (m(/^\/v1\/offerings\/[^/]+$/) && method === "GET") {
      return json(route, 200, {
        offering,
        stats: offering.stats,
        pipeline: [
          {
            contactId: "c1",
            firstName: "Dana",
            lastName: "Lee",
            email: "dana@example.com",
            stage: "approved",
            approvedAt: "2026-11-01T10:00:00Z",
          },
        ],
      });
    }
    // LP portal
    if (path === "/v1/lp/dashboard") {
      return json(route, 200, {
        totals: {
          contributedCents: "10000000",
          distributedCents: "1250000",
          currentValueCents: "8400000",
          irr: "0.0912",
          equityMultiple: "0.9650",
          dpi: "0.125",
          rvpi: "0.84",
          tvpi: "0.965",
        },
        holdings: lpHoldings,
      });
    }
    if (path === "/v1/lp/transactions") {
      return json(route, 200, {
        items: [
          {
            date: "2025-03-01",
            type: "contribution",
            fundName: "Riverside Apartments LLC",
            entityName: "Morgan Family Trust",
            amountCents: "7500000",
            method: "wire",
          },
          {
            date: "2026-09-30",
            type: "return_of_capital",
            fundName: "Riverside Apartments LLC",
            entityName: "Morgan Family Trust",
            amountCents: "1250000",
            method: "ach",
          },
        ],
      });
    }
    if (path === "/v1/lp/documents") {
      return json(route, 200, {
        items: documents.filter((d) => d.publishedAt),
        taxCenter: { "2025": [documents[2]], "2024": [documents[3]] },
      });
    }
    if (path === "/v1/lp/bank-details") {
      return json(route, 200, {
        items: [
          {
            distributionId: ID.dist,
            fundName: "Riverside Apartments LLC",
            distributionDate: "2026-09-30",
            entityId: ID.entity1,
            entityName: "Morgan Family Trust",
            amountCents: "6360000",
            bankDetails: {
              state: "needed",
              routingNumber: null,
              accountLast4: null,
              accountType: null,
              matchesPrevious: null,
              confirmedAs: null,
              confirmedAt: null,
              usableAfter: null,
            },
          },
        ],
      });
    }
    if (m(/^\/v1\/lp\/bank-details\/[^/]+\/[^/]+$/) && method === "PUT") {
      return json(route, 200, { usableAfter: "2099-10-03T15:00:00Z" });
    }
    if (path === "/v1/lp/updates")
      return json(route, 200, {
        items: [{ id: ID.update, subject: communications[0]!.subject, sentAt: "2026-10-05T14:00:00Z" }],
      });
    if (m(/^\/v1\/lp\/updates\/[^/]+$/)) {
      return json(route, 200, {
        id: ID.update,
        subject: communications[0]!.subject,
        sentAt: "2026-10-05T14:00:00Z",
        bodyMarkdown:
          "## Highlights\n\nOccupancy reached **94%**.\n\n<script>alert(1)</script>\n\n[Unsafe](javascript:alert(1)) and [safe](https://example.com).",
      });
    }
    if (path === "/v1/settings/organization" && method === "GET")
      return json(route, 200, { organization: orgSettings });
    if (path === "/v1/settings/organization" && method === "PATCH") {
      const b = body as { name?: string; branding?: typeof orgSettings.branding };
      return json(route, 200, {
        organization: {
          ...orgSettings,
          name: b.name ?? orgSettings.name,
          branding: { ...orgSettings.branding, ...b.branding },
        },
      });
    }
    if (path === "/v1/settings/members" && method === "GET") return json(route, 200, team);
    if (path === "/v1/settings/nacha" && method === "GET") return json(route, 200, { settings: null });
    return json(route, 404, { error: { code: "not_found", message: `No fixture for ${method} ${path}` } });
  });
  return { requests };
}

/** LP session fixture. */
export async function mockLpSession(page: Page): Promise<void> {
  await page.route("**/api/me", (route) =>
    json(route, 200, {
      user: { id: "u2", email: "jordan@example.com", displayName: "Jordan Morgan" },
      memberships: [
        { organizationId: "o1", organizationName: "Example Capital Partners", slug: "example", role: "lp" },
      ],
      activeOrganizationId: "o1",
      mfaVerified: true,
    }),
  );
}
