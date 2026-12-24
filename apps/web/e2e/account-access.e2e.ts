// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from "@playwright/test";
import { ID, mockApi, mockLpSession } from "./fixtures";
import {
  expectNoHorizontalScroll,
  expectNoSeriousA11yViolations,
  findSmallTouchTargets,
  mockGpSession,
} from "./helpers";

async function reply(page: Page, path: string, status: number, body: unknown) {
  const bodies: unknown[] = [];
  await page.route(`**/api${path}`, (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return bodies;
}

test("forgot password: from sign-in to a neutral confirmation", async ({ page }) => {
  const sent = await reply(page, "/auth/password/forgot", 200, { ok: true });
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  // Sign-in has an Email field too, so wait for the new page before typing.
  await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
  await page.getByLabel("Email").fill("dana@example.com");
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByText("If dana@example.com has an account")).toBeVisible();
  expect(sent).toEqual([{ email: "dana@example.com" }]);
});

test("reset password: checks the fields, sends the link's token, then clears it from the URL", async ({
  page,
}) => {
  const sent = await reply(page, "/auth/password/reset", 200, { ok: true });
  await page.goto("/reset-password#token=abc.def");
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("a long enough password");
  await page.getByLabel("New password again").fill("a long enough password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("Your password is set.")).toBeVisible();
  expect(sent).toEqual([{ token: "abc.def", password: "a long enough password" }]);
  expect(page.url()).not.toContain("abc.def");
});

test("reset password: an expired link offers a new one", async ({ page }) => {
  await page.goto("/reset-password");
  await expect(page.getByRole("link", { name: "Get a new link" })).toBeVisible();
});

test("server admin signs in and creates an organization", async ({ page }) => {
  let signedIn = false;
  const created: unknown[] = [];
  await page.route("**/api/super-admin/**", (route) => {
    const req = route.request();
    const send = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (req.url().endsWith("/login")) {
      signedIn = true;
      return send(200, { ok: true });
    }
    if (!signedIn) return send(401, { error: { code: "unauthenticated", message: "Sign in required" } });
    if (req.method() === "POST") {
      created.push(req.postDataJSON());
      return send(201, { organizationId: "o9", existingUser: false });
    }
    return send(200, {
      items: [
        {
          id: "o1",
          name: "Example Capital Partners",
          slug: "example",
          createdAt: "2026-12-01T10:00:00Z",
          adminEmails: ["alex@example.com"],
        },
      ],
    });
  });
  await page.goto("/admin");
  await expectNoSeriousA11yViolations(page);
  await page.getByLabel("Username").fill("operator");
  await page.getByLabel("Password").fill("a long operator password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("alex@example.com").filter({ visible: true }).first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await findSmallTouchTargets(page, "main")).toEqual([]);
  await expectNoSeriousA11yViolations(page);

  await page.getByLabel("Organization name").fill("Harbor Capital");
  await page.getByLabel("Short name").fill("Harbor Capital");
  await page.getByLabel("Admin's name").fill("Dana Lee");
  await page.getByLabel("Admin's email").fill("dana@example.com");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("Use 2 to 63 lowercase letters")).toBeVisible();
  await page.getByLabel("Short name").fill("harbor");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("dana@example.com was emailed a link to choose a password")).toBeVisible();
  expect(created).toEqual([
    {
      organizationName: "Harbor Capital",
      organizationSlug: "harbor",
      adminName: "Dana Lee",
      adminEmail: "dana@example.com",
    },
  ]);
});

test("LP sees what a capital call costs and how to pay it", async ({ page }) => {
  await mockLpSession(page);
  await mockApi(page);
  await page.goto("/portal");
  await expect(page.getByText("Riverside Apartments LLC: $20,000.00 by Jan 15, 2099")).toBeVisible();
  await page.getByRole("link", { name: "See how to pay" }).click();
  const section = page.getByRole("region", { name: "Capital calls" });
  await expect(section.getByText("$5,000.00 of $25,000.00 received.")).toBeVisible();
  await expect(section.getByText("5550001111")).toBeVisible();
  await expect(section.getByText("confirm these details by phone")).toBeVisible();
});

test("GP records a returned ACH payment on a capital call", async ({ page }) => {
  await mockGpSession(page);
  const { requests } = await mockApi(page);
  await page.goto(`/app/capital-calls/${ID.call}`);
  await page
    .getByRole("button", { name: "Actions for the payment from Morgan Family Trust" })
    .filter({ visible: true })
    .click();
  // A dropdown menu on desktop, a sheet of buttons on phones.
  await page
    .getByRole("menuitem", { name: "Record ACH return" })
    .or(page.getByRole("button", { name: "Record ACH return" }))
    .click();
  const dialog = page.getByRole("dialog", { name: /Record returned payment/ });
  await dialog.getByRole("button", { name: "Record return" }).click();
  await expect(dialog.getByText("Choose what the bank reported.")).toBeVisible();
  await dialog.getByLabel("What the bank reported").selectOption("R01");
  await expectNoSeriousA11yViolations(page);
  await dialog.getByRole("button", { name: "Record return" }).click();
  await expect(page.getByText("Return recorded")).toBeVisible();
  await expect(
    page
      .getByText(/R01: Not enough money/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  expect(requests.find((r) => r.path.endsWith("/return"))?.body).toMatchObject({ returnCode: "R01" });
});

test("GP adds payment instructions, and half-filled wire details are refused", async ({ page }) => {
  await mockGpSession(page);
  const { requests } = await mockApi(page);
  await page.goto(`/app/offerings/${ID.offering}`);
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Payment instructions" }) });
  await card.getByRole("button", { name: "Add" }).click();
  const dialog = page.getByRole("dialog", { name: "Payment instructions" });
  await dialog.getByLabel("Bank name").fill("First Example Bank");
  await dialog.getByRole("button", { name: "Save instructions" }).click();
  await expect(dialog.getByText("Routing numbers are 9 digits.")).toBeVisible();
  await dialog.getByLabel("Account name").fill("Riverside Apartments LLC");
  await dialog.getByLabel("Routing number").fill("021000021");
  await dialog.getByLabel("Account number").fill("5550001111");
  await dialog.getByRole("button", { name: "Save instructions" }).click();
  await expect(page.getByText("Payment instructions saved")).toBeVisible();
  expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
    wire: {
      bankName: "First Example Bank",
      accountName: "Riverside Apartments LLC",
      routingNumber: "021000021",
      accountNumber: "5550001111",
    },
  });
});
