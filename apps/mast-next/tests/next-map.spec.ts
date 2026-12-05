import { expect, test } from "@playwright/test";
import { busiest, counts, fixture, open, openProject, scenario, ticketsOf } from "./next-helpers";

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
  test("the Map starts on All projects, and a run's current node is the one drawn as current", async ({ page, request }) => {
    const sc = await scenario(request);
    const run = sc.runs.find((r) => (r.state === "waiting" || r.state === "running") && r.currentNode)!;
    expect(run).toBeTruthy();
    const w = await open(page);
    await expect(page.locator("[data-level]").first()).toHaveAttribute("data-level", "1");
    const node = page.getByTestId(`node-flow-${busiest.id}-${run.currentNode}`);
    await expect(node).toHaveClass(/\bcur\b/);
    await expect(node).toHaveAttribute("data-state", /running|waiting/);
    w.clean();
  });
  test("opening a node zooms in on it and Follow is on, so the camera stays on the run's current node", async ({ page, request }) => {
    const sc = await scenario(request);
    const run = sc.runs.find((r) => (r.state === "waiting" || r.state === "running") && r.currentNode)!;
    await open(page);
    await expect(page.getByTestId("follow")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId(`node-flow-${busiest.id}-${run.currentNode}`).dispatchEvent("click");
    await expect(page.locator("[data-level]").first()).toHaveAttribute("data-level", "3");
    await expect(page.getByTestId(`node-flow-${busiest.id}-${run.currentNode}`)).toHaveClass(/\bsel\b/);
  });
});
