// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";

/**
 * Visual snapshot tests. Skipped until baselines are generated and committed:
 *   VISUAL_SNAPSHOTS=1 pnpm exec playwright test visual --update-snapshots
 * then commit e2e/__screenshots__ and run with VISUAL_SNAPSHOTS=1 in CI.
 */
const enabled = !!process.env.VISUAL_SNAPSHOTS;

for (const path of ["/styleguide", "/login"]) {
  test(`visual: ${path}`, async ({ page }) => {
    test.skip(!enabled, "Visual baselines are not committed yet (set VISUAL_SNAPSHOTS=1 to run).");
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const name = path === "/" ? "root" : path.slice(1).replace(/\//g, "-");
    await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true });
  });
}
