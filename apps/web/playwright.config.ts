// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig, type Project } from "@playwright/test";

/**
 * E2E, accessibility and layout tests. Runs against a production build (`next build && next
 * start`) unless PLAYWRIGHT_BASE_URL points at an already running server.
 *
 * Browsers are not downloaded automatically: run `pnpm exec playwright install chromium webkit`, or
 * set PW_CHROMIUM_CHANNEL=chrome to use a locally installed Google Chrome for the chromium projects.
 */
const PORT = Number(process.env.PORT ?? 3100);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

export const VIEWPORTS = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
] as const;

const browsers = ["chromium", "webkit"] as const;

const projects: Project[] = browsers.flatMap((browserName) =>
  VIEWPORTS.map((viewport) => ({
    name: `${browserName}-${viewport.width}`,
    use: {
      browserName,
      viewport,
      deviceScaleFactor: 1,
      hasTouch: viewport.width < 768,
      // Optional: use an installed browser channel (e.g. "chrome") instead of a downloaded build.
      ...(browserName === "chromium" && process.env.PW_CHROMIUM_CHANNEL
        ? { channel: process.env.PW_CHROMIUM_CHANNEL }
        : {}),
    },
  })),
);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  snapshotPathTemplate: "{testDir}/__screenshots__/{projectName}/{arg}{ext}",
  use: {
    baseURL,
    trace: "retain-on-failure",
    colorScheme: "light",
  },
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled" },
  },
  projects,
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `pnpm exec next build && pnpm exec next start -p ${PORT}`,
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 240_000,
      },
});
