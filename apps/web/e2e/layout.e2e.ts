// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, findSmallTouchTargets, mockGpSession, viewportWidth } from "./helpers";

const PAGES = ["/styleguide", "/login", "/login/mfa", "/setup-mfa"];

for (const path of PAGES) {
  test(`no horizontal scrolling: ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
}

test("no horizontal scrolling: investors list (fixture data)", async ({ page }) => {
  await mockGpSession(page);
  await page.goto("/app/investors");
  await expect(
    page.getByText("Investor Number 1", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("touch targets are at least 44x44 on the styleguide", async ({ page }) => {
  await page.goto("/styleguide");
  expect(await findSmallTouchTargets(page, "main")).toEqual([]);
});

test("touch targets are at least 44x44 on login", async ({ page }) => {
  await page.goto("/login");
  expect(await findSmallTouchTargets(page)).toEqual([]);
});

test("responsive table: cards below 768px, table at 768px and wider", async ({ page }) => {
  await page.goto("/styleguide#table");
  const table = page.getByRole("table", { name: "Investor positions" });
  const cards = page.getByRole("region", { name: "Investor positions" });
  if (viewportWidth(page) >= 768) {
    await expect(table).toBeVisible();
    await expect(cards).toBeHidden();
  } else {
    await expect(table).toBeHidden();
    await expect(cards).toBeVisible();
  }
});

test("GP shell: sidebar on desktop, bottom tabs with More sheet on mobile", async ({ page }) => {
  await mockGpSession(page);
  await page.goto("/app/investors");
  await expect(page.getByRole("heading", { level: 1, name: "Investors" })).toBeVisible();
  if (viewportWidth(page) >= 768) {
    await expect(page.getByRole("link", { name: "Distributions" })).toBeVisible();
  } else {
    await page.getByRole("button", { name: "More", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "More" });
    await expect(sheet.getByRole("link", { name: "Distributions" })).toBeVisible();
  }
});

test("investors list loads more with a cursor", async ({ page }) => {
  await mockGpSession(page);
  await page.goto("/app/investors");
  await expect(
    page.getByText("Investor Number 25", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(
    page.getByText("Investor Number 30", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toBeHidden();
});
