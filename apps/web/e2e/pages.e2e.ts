// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import { ID, dashboard, mockApi, mockLpSession } from "./fixtures";
import {
  expectNoHorizontalScroll,
  expectNoSeriousA11yViolations,
  findSmallTouchTargets,
  mockGpSession,
} from "./helpers";

/** Each page with a piece of text that proves its fixture data rendered. */
const GP_PAGES: Array<[string, string]> = [
  ["/app", "Capital call overdue since Nov 30, 2026"],
  ["/app/capital-calls", "Dec 31, 2026"],
  [`/app/capital-calls/${ID.call}`, "Priya Raman IRA"],
  ["/app/distributions", "Standard 8% pref, 70/30"],
  [`/app/distributions/${ID.dist}`, "Breakdown by tier"],
  [`/app/funds/${ID.fund}/plans/new`, "Plan name"],
  ["/app/documents", "Q3 2026 investor report"],
  ["/app/documents/k1/new", "ZIP file"],
  [`/app/documents/k1/${ID.k1}`, "chen.pdf"],
  ["/app/investors/import", "What are you importing?"],
  ["/app/reports", "Large reports"],
  ["/app/updates", "Q3 2026 update: lease-up ahead of plan"],
  ["/app/updates/new", "Preview recipients"],
  [`/app/updates/${ID.update}`, "Dana Lee"],
  ["/app/offerings", "Riverside Apartments"],
  [`/app/offerings/${ID.offering}`, "Pipeline"],
  ["/app/offerings/new", "Web address"],
  ["/app/funds", "Harbor Industrial Fund I"],
  [`/app/funds/${ID.fund}`, "Chen Holdings LLC"],
  ["/app/settings", "Organization and branding"],
  ["/app/account", "Current password"],
];

const LP_PAGES: Array<[string, string]> = [
  ["/portal", "Current value"],
  ["/portal/investments", "Harbor Industrial Fund I"],
  ["/portal/documents", "Q3 2026 investor report"],
  ["/portal/tax-center", "2025 Schedule K-1"],
  ["/portal/updates", "Q3 2026 update: lease-up ahead of plan"],
  [`/portal/updates/${ID.update}`, "Occupancy reached"],
  ["/portal/bank-details", "Morgan Family Trust"],
  ["/portal/profile", "Current password"],
];

for (const [path, marker] of [...GP_PAGES, ...LP_PAGES]) {
  test(`page renders, passes axe, and fits the viewport: ${path}`, async ({ page }) => {
    if (path.startsWith("/portal")) await mockLpSession(page);
    else await mockGpSession(page);
    await mockApi(page);
    await page.goto(path);
    await expect(page.getByText(marker).filter({ visible: true }).first()).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expectNoHorizontalScroll(page);
    expect(await findSmallTouchTargets(page, "main")).toEqual([]);
    await expectNoSeriousA11yViolations(page);
  });
}

test("LP update renders markdown without raw HTML or unsafe links", async ({ page }) => {
  await mockLpSession(page);
  await mockApi(page);
  await page.goto(`/portal/updates/${ID.update}`);
  const main = page.locator("main");
  await expect(main.getByRole("heading", { name: "Highlights" })).toBeVisible();
  await expect(main.locator("script")).toHaveCount(0);
  // The fixture's raw <script> must show up as escaped text, not run.
  // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
  await expect(main.getByText("<script>alert(1)</script>")).toBeVisible();
  await expect(main.getByRole("link", { name: "safe", exact: true })).toHaveAttribute(
    "href",
    "https://example.com",
  );
  await expect(main.getByRole("link", { name: "Unsafe" })).toHaveCount(0);
});

test("distribution detail shows the per-tier split and explains dual control", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto(`/app/distributions/${ID.dist}`);
  const tiers = page.getByText("Profit split (split)").filter({ visible: true }).first();
  await expect(tiers).toBeVisible();
  await expect(page.getByText("$10,200.00").filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Authorize payment" }).click();
  const dialog = page.getByRole("dialog", { name: "Authorize payment" });
  await dialog.getByRole("button", { name: "Authorize" }).click();
  await expect(dialog.getByText("A different admin must authorize this distribution")).toBeVisible();
});

test("import wizard: dry run shows row errors and blocks the commit", async ({ page }) => {
  await mockGpSession(page);
  const api = await mockApi(page);
  await page.goto("/app/investors/import");
  await page.getByLabel("CSV file").setInputFiles({
    name: "contacts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "First Name,Last Name,Email,Notes\nAda,Lovelace,ada@example.com,x\nAlan,Turing,alan@example.com,y\nGrace,Hopper,not-an-email,z\n",
    ),
  });
  await expect(page.getByText("contacts.csv: 4 columns, 3 rows")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByLabel("First name")).toHaveValue("First Name");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Not a valid email address").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Ignored columns: notes")).toBeVisible();
  const dry = api.requests.find((r) => r.method === "POST" && r.path === "/v1/imports");
  expect(dry?.body).toMatchObject({
    kind: "contacts",
    dryRun: true,
    mapping: { first_name: "First Name", email: "Email" },
  });
  await page.getByRole("button", { name: "Import now" }).click();
  await expect(page.getByText("Fix the row errors in your file")).toBeVisible();
  expect(api.requests.filter((r) => r.method === "POST" && r.path === "/v1/imports")).toHaveLength(1);
});

test("reports: full tax IDs need an explicit opt-in with a warning", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto("/app/reports");
  await page.getByLabel("Report", { exact: true }).selectOption("tax_package");
  const box = page.getByLabel("Include full tax IDs");
  await expect(box).not.toBeChecked();
  await expect(page.getByText(/full Social Security and Employer Identification Numbers/)).toBeHidden();
  await box.check();
  await expect(page.getByText(/full Social Security and Employer Identification Numbers/)).toBeVisible();
  await page.getByRole("button", { name: "Download report" }).click();
  await expect(page.getByText("The tax package needs a fund.")).toBeVisible();
});

test("K-1 review lists candidates by name for ambiguous files", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto(`/app/documents/k1/${ID.k1}`);
  const select = page.getByLabel("Investing entity for chen.pdf");
  await expect(select).toHaveValue(ID.entity2);
  await expect(select.locator("option").nth(1)).toHaveText(/Chen Holdings LLC \(matched on name, 82%\)/);
});

test("update composer previews markdown and the audience", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto(`/app/updates/${ID.draftUpdate}`);
  await page.getByRole("textbox", { name: "Message" }).fill("# Title\n\n**Bold** <b>raw</b>");
  await page.getByRole("tab", { name: "Preview" }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("heading", { name: "Title" })).toBeVisible();
  await expect(panel.locator("b")).toHaveCount(0);
  await page.getByRole("button", { name: "Preview recipients" }).click();
  await expect(page.getByRole("status").filter({ hasText: "42" })).toContainText("42 recipients");
});

test("dashboard links each attention item to the page that resolves it", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto("/app");
  const attention = page.getByRole("region", { name: "Needs attention" });
  await expect(
    attention.getByRole("link", { name: /Distribution waiting for authorization/ }),
  ).toHaveAttribute("href", `/app/distributions/${ID.dist}`);
  await expect(
    attention.getByText("Another admin must authorize this: you created or confirmed it."),
  ).toBeVisible();
  await expect(attention.getByRole("link", { name: /3 subscriptions to countersign/ })).toHaveAttribute(
    "href",
    `/app/offerings/${ID.offering}`,
  );
  await expect(page.getByText("$12,500,000").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Confirmed a distribution" })).toBeVisible();
});

test("dashboard shows getting started for an empty organization", async ({ page }) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.route("**/api/v1/dashboard", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        totals: {
          ...dashboard.totals,
          funds: 0,
          investors: 0,
          commitmentCents: "0",
          contributedCents: "0",
          unfundedCents: "0",
          distributedCents: "0",
        },
        funds: [],
        attention: { checked: dashboard.attention.checked, items: [] },
        activity: [],
      }),
    }),
  );
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Import from CSV" })).toHaveAttribute(
    "href",
    "/app/investors/import",
  );
  await expect(page.getByRole("link", { name: "Go to Funds" })).toHaveAttribute("href", "/app/funds");
  await expectNoHorizontalScroll(page);
  await expectNoSeriousA11yViolations(page);
});

test("settings: branding preview follows the form; team lists members and invitations", async ({ page }) => {
  await mockGpSession(page);
  const { requests } = await mockApi(page);
  await page.goto("/app/settings");
  const color = page.getByLabel("Brand color", { exact: true });
  await color.fill("#0f766e");
  const preview = page.locator("[data-branded]").filter({ hasText: "Primary action" }).last();
  await expect(preview).toHaveCSS("--os-brand", "#0f766e");
  await color.fill("teal");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Use a hex color such as #1d5b85.")).toBeVisible();
  await color.fill("#0F766E");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Organization updated")).toBeVisible();
  expect(requests.find((r) => r.method === "PATCH")?.body).toMatchObject({
    branding: { primaryColor: "#0f766e", logoUrl: null },
  });

  await page.getByRole("tab", { name: "Team" }).click();
  await expect(page.getByText("Sam Ortiz").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Needs 2-step setup").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("pat@example.com").filter({ visible: true }).first()).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("GP sees each investor's bank details for a distribution, with changed accounts flagged", async ({
  page,
}) => {
  await mockGpSession(page);
  await mockApi(page);
  await page.goto(`/app/distributions/${ID.dist}`);
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Bank details" }) });
  await expect(section.getByText("Changed since last time").filter({ visible: true }).first()).toBeVisible();
  await expect(section.getByText("Needed").filter({ visible: true }).first()).toBeVisible();
  await expect(section.getByRole("button", { name: "Send reminder" })).toBeVisible();
});

test("LP confirms bank details for a distribution, with the account entered twice", async ({ page }) => {
  await mockLpSession(page);
  await mockApi(page);
  await page.goto("/portal");
  await page.getByRole("link", { name: "Confirm bank details" }).click();
  await expect(page).toHaveURL(/\/portal\/bank-details$/);
  await page.getByRole("button", { name: "Confirm bank details" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Routing number").fill("021000021");
  await dialog.getByLabel("Account number", { exact: true }).fill("123456789");
  await dialog.getByLabel("Account number again").fill("123456780");
  await dialog.getByRole("button", { name: "Confirm bank details" }).click();
  await expect(dialog.getByText("The account numbers don't match.")).toBeVisible();
  await dialog.getByLabel("Account number again").fill("123456789");
  await dialog.getByRole("button", { name: "Confirm bank details" }).click();
  await expect(page.getByText("Bank details confirmed")).toBeVisible();
});
