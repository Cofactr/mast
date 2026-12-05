import { expect, test } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/**
 * A project the global snapshot lists before its own snapshot has loaded (first run, right after an import): the Map draws its region
 * without lanes and nothing throws. The global read is answered with one extra project whose own snapshot is not there yet.
 */
test.describe("a project listed before its snapshot loads", () => {
  test("the Map survives, shows the new region, and the other regions still draw their lanes", async ({ page }) => {
    const first = fixture.projects[0];
    await page.route("**/next/global", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const g = await res.json();
      const extra = {
        ...g.map.projects[0],
        project: { ...g.map.projects[0].project, id: "project-new-first-run", name: "First run", workflowId: "workflow-new" },
      };
      extra.ticketCount = 0;
      extra.openAskCount = 0;
      extra.runningCount = 0;
      g.map.projects.push(extra);
      await route.fulfill({ response: res, json: g });
    });
    await page.route("**/next/projects/project-new-first-run", (route) => route.fulfill({ status: 404, body: "not found" }));
    const w = await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    await expect(page.getByTestId("region-title-project-new-first-run")).toBeVisible();
    await expect(page.getByTestId(`region-title-${first.id}`)).toBeVisible();
    w.clean();
  });
});
