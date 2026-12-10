import { expect, test } from "@playwright/test";
import { fixture, open, projectControl } from "./next-helpers";

/**
 * A project the global snapshot lists before its own snapshot has loaded (first run, right after an import): the Map draws its region
 * without lanes and nothing throws. The global read is answered with one extra project whose own snapshot is not there yet.
 */
test.describe("a project listed before its snapshot loads", () => {
  test("the Map survives, shows the new region, and the other regions still draw their lanes", async ({ page }) => {
    const first = fixture.projects[0];
    const withExtra = (g: any) => {
      const extra = {
        ...g.map.projects[0],
        project: { ...g.map.projects[0].project, id: "project-new-first-run", name: "First run", workflowId: "workflow-new" },
      };
      extra.ticketCount = 0;
      extra.openAskCount = 0;
      extra.runningCount = 0;
      return { ...g, map: { ...g.map, projects: [...g.map.projects, extra] } };
    };
    await page.route("**/next/global", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, json: withExtra(await res.json()) });
    });
    // the event stream's first frame is the global snapshot too, so it lists the same extra project
    await page.route("**/next/global/events", async (route) => {
      const res = await route.fetch({ url: route.request().url().replace("/events", "") });
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*", "cache-control": "no-cache" },
        body: `data: ${JSON.stringify(withExtra(await res.json()))}\n\n`,
      });
    });
    await page.route("**/next/projects/project-new-first-run", (route) => route.fulfill({ status: 404, body: "not found" }));
    const thrown: string[] = [];
    page.on("pageerror", (e) => thrown.push(e.message));
    // the 404 for the new project's snapshot is the point of the test, so only thrown errors count
    await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    await expect(await projectControl(page, "project-new-first-run")).toBeVisible();
    const firstControl = await projectControl(page, first.id);
    await expect(firstControl).toBeVisible();
    await firstControl.click();
    await expect(page.getByTestId("project-title")).toHaveText(first.name);
    expect(thrown).toEqual([]);
  });
});
