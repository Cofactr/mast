import { expect, test } from "@playwright/test";
import { fixture, open, openByProject, ticketsOf } from "./next-helpers";

/** The canvas Map on the real-shaped fixture. */
test.describe("map", () => {
  test("every project is a region, laid out without positions in the store", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    for (const p of fixture.projects) await expect(page.getByTestId(`region-title-${p.id}`)).toBeVisible();
    w.clean();
  });
  test("each region says how many decisions are waiting in its project", async ({ page }) => {
    await open(page);
    for (const p of fixture.projects.slice(0, 4)) {
      const n = openByProject(p.id);
      await expect(page.getByTestId(`region-sum-${p.id}`)).toContainText(`${n} ${n === 1 ? "decision" : "decisions"}`);
    }
  });
  test("a region title opens its project", async ({ page }) => {
    await open(page);
    const p = fixture.projects.find((x) => ticketsOf(x.id).length > 0)!;
    await page.getByTestId(`region-title-${p.id}`).click();
    await expect(page.getByTestId("project-hub")).toBeVisible();
  });
});
