import { expect, test } from "@playwright/test";
import { activeRunOf, busiest, counts, fixture, open, openProject, scenario, ticketsOf } from "./next-helpers";

/** The canvas Map on the real-shaped fixture. */
test.describe("map", () => {
  test("every project is a region, laid out without positions in the store", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    for (const p of fixture.projects) await expect(page.getByTestId(`region-title-${p.id}`)).toBeVisible();
    w.clean();
  });
  test("each region says how many decisions are waiting in its project", async ({ page, request }) => {
    const by = (await counts(request)).byProject;
    await open(page);
    for (const p of fixture.projects.slice(0, 4)) {
      const n = by[p.id] ?? 0;
      await expect(page.getByTestId(`region-sum-${p.id}`)).toContainText(`${n} ${n === 1 ? "decision" : "decisions"}`);
    }
  });
  test("a region title opens its project", async ({ page }) => {
    await open(page);
    const p = fixture.projects.find((x) => ticketsOf(x.id).length > 0)!;
    await openProject(page, p.id);
  });
  test("the Map starts on All projects, and the lane draws one current step for the project's active run", async ({ page, request }) => {
    expect(activeRunOf(await scenario(request))).toBeTruthy();
    const w = await open(page);
    await expect(page.locator("[data-level]").first()).toHaveAttribute("data-level", "1");
    const current = page.locator(`[data-testid^="node-flow-${busiest.id}-"].cur`);
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute("data-state", /running|waiting/);
    w.clean();
  });
  test("zooming back into a workflow starts on the run's current step", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("follow")).toHaveAttribute("aria-pressed", "true");
    const level = page.locator("[data-level]").first();
    const lane = page.locator(`[data-testid^="node-flow-${busiest.id}-"]`);
    const current = (await lane.locator("xpath=self::*[contains(@class,' cur')]").first().getAttribute("data-testid"))!;
    // pressing a step on the All projects map opens its project (level 2); zooming in goes to the run's current step, not the pressed one
    const other = (
      await lane.evaluateAll((els) => els.filter((e) => !/\bcur\b/.test(e.className)).map((e) => e.getAttribute("data-testid")!))
    )[0];
    await page.getByTestId(other).dispatchEvent("click");
    await expect(level).toHaveAttribute("data-level", "2");
    await page.getByTestId("zoom-in").click();
    await expect(level).toHaveAttribute("data-level", "3");
    await expect(page.getByTestId(current)).toHaveClass(/\bsel\b/);
  });
});

test("project titles are readable and clickable at 1100 pixels with Inbox open", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page);
  const title = page.getByTestId(`region-title-${busiest.id}`);
  const fontSize = await title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize) * new DOMMatrix(getComputedStyle(element.closest('[data-testid="world"]')!).transform).a);
  expect(fontSize).toBeGreaterThanOrEqual(10);
  await title.click();
  await expect(page.getByTestId("project-hub")).toBeVisible();
});
