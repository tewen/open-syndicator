// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import { expectNoSeriousA11yViolations, mockGpSession, viewportWidth } from "./helpers";

const PUBLIC_PAGES = [
  "/styleguide",
  "/login",
  "/login/mfa",
  "/setup-mfa",
  "/forgot-password",
  "/reset-password",
];

for (const path of PUBLIC_PAGES) {
  test(`axe: ${path} has no serious or critical violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });
}

test("axe: styleguide in dark mode", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/styleguide");
  await expectNoSeriousA11yViolations(page);
});

test("axe: open dialog", async ({ page }) => {
  await page.goto("/styleguide");
  await page.getByRole("button", { name: "Open dialog" }).click();
  await expect(page.getByRole("dialog", { name: "Rename offering" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("axe: investors page with fixture data", async ({ page }) => {
  await mockGpSession(page);
  await page.goto("/app/investors");
  await expect(
    page.getByText("Investor Number 1", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("login form shows labelled errors", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  const email = page.getByLabel("Email");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(/Enter your email address/);
});

test("dialog traps focus, closes on Escape and returns focus", async ({ page }) => {
  await page.goto("/styleguide");
  const trigger = page.getByRole("button", { name: "Open dialog" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Rename offering" });
  await expect(page.getByLabel("Offering name")).toBeFocused();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("action menu is a dropdown on desktop and a bottom sheet on mobile", async ({ page }) => {
  await page.goto("/styleguide");
  await page.getByRole("button", { name: "Offering actions" }).click();
  if (viewportWidth(page) >= 768) {
    await expect(page.getByRole("menu", { name: "Offering actions" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
  } else {
    await expect(page.getByRole("dialog", { name: "Offering actions" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  }
});
