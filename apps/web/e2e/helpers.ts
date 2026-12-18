// SPDX-License-Identifier: AGPL-3.0-only
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route } from "@playwright/test";

/** Run axe with WCAG 2.x A/AA rules and fail on serious or critical violations. */
export async function expectNoSeriousA11yViolations(page: Page, include?: string): Promise<void> {
  // Let entrance animations finish so contrast is measured on final colors.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const summary = blocking.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
  }));
  expect(summary, JSON.stringify(summary, null, 2)).toEqual([]);
}

/** Assert the page does not scroll horizontally. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `page is ${scrollWidth}px wide in a ${clientWidth}px viewport`).toBeLessThanOrEqual(
    clientWidth,
  );
}

/** Interactive controls that are visible and smaller than 44x44 CSS px. */
export async function findSmallTouchTargets(page: Page, scope = "body"): Promise<string[]> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel) ?? document.body;
    const els = root.querySelectorAll<HTMLElement>(
      'button, [role="tab"], [role="menuitem"], select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea',
    );
    const small: string[] = [];
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return; // not rendered
      if (r.width < 43.5 || r.height < 43.5) {
        small.push(
          `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}" ${Math.round(r.width)}x${Math.round(r.height)}`,
        );
      }
    });
    return small;
  }, scope);
}

export function viewportWidth(page: Page): number {
  return page.viewportSize()?.width ?? 0;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Test fixtures for the GP shell: intercepts /api calls in the browser (no server involved). */
export async function mockGpSession(page: Page): Promise<void> {
  await page.route("**/api/me", (route) =>
    json(route, 200, {
      user: { id: "u1", email: "alex@example.com", displayName: "Alex Morgan" },
      memberships: [
        {
          organizationId: "o1",
          organizationName: "Example Capital Partners",
          slug: "example",
          role: "gp_admin",
        },
        {
          organizationId: "o2",
          organizationName: "Second Street Holdings",
          slug: "second",
          role: "gp_staff",
        },
      ],
      activeOrganizationId: "o1",
      mfaVerified: true,
    }),
  );
  await page.route("**/api/v1/contacts*", (route) => {
    const url = new URL(route.request().url());
    const cursor = url.searchParams.get("cursor");
    const offset = cursor ? Number(cursor) : 0;
    const items = Array.from({ length: cursor ? 5 : 25 }, (_, i) => {
      const n = offset + i + 1;
      return {
        id: `c${n}`,
        firstName: `Investor`,
        lastName: `Number ${n}`,
        email: `investor${n}@example.com`,
        status: (["lead", "prospect", "investor", "inactive"] as const)[n % 4],
        tags: n % 3 === 0 ? ["506(c)", "repeat"] : [],
        createdAt: "2026-03-14T12:00:00.000Z",
      };
    });
    return json(route, 200, { items, nextCursor: cursor ? null : "25" });
  });
}
