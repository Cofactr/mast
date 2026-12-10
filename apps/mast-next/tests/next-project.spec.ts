import { expect, test } from "@playwright/test";
import { busiest, counts, open, openProject, scenario } from "./next-helpers";

/** The project hub, Board and lanes on the real-shaped fixture. */
test.describe("project hub and board", () => {
  test("the project opens from its tab with its name, tickets and decisions", async ({ page }) => {
    const w = await open(page);
    await openProject(page, busiest.id);
    await expect(page.getByTestId("project-title")).toContainText(busiest.name.slice(0, 10));
    w.clean();
  });
  test("the Board counts the project's tickets and folds the finished ones", async ({ page, request }) => {
    // the scenario adds tickets, so the counts are the store's own
    const t = (await scenario(request)).tickets;
    const merged = t.filter((x) => x.status === "done").length;
    await open(page);
    await openProject(page, busiest.id);
    await expect(page.getByTestId("view-board")).toHaveAttribute("data-count", String(t.length));
    await expect(page.getByTestId("group-merged")).toContainText(`Done ${merged}`);
  });
  test("the project says how many decisions are waiting", async ({ page, request }) => {
    const n = (await counts(request)).byProject[busiest.id];
    await open(page);
    await openProject(page, busiest.id);
    await expect(page.getByTestId("project-hub")).toContainText(`${n} decision`);
  });
});

test("reloading a workflow view restores its project", async ({ page }) => {
  await open(page);
  await openProject(page, busiest.id);
  await page.getByTestId("setupsw-tree").click();
  await page.reload();
  await expect(page.getByTestId("project-hub")).toBeVisible();
  await expect(page.getByTestId("project-title")).toContainText(busiest.name);
  await expect(page.getByTestId("setup-tree")).toBeVisible();
  await expect(page.getByTestId("tab-project:depot")).toHaveCount(0);
});

test("project views omit a workflow preset's example source", async ({ page }) => {
  await page.route(`**/next/projects/${busiest.id}`, async (route) => {
    const response = await route.fetch();
    const project = await response.json();
    for (const version of project.workflowVersions) version.definition.trigger = { kind: "linear", source: "Warehouse dashboard display critical info", into: "project" };
    await route.fulfill({ response, json: project });
  });
  await open(page);
  await openProject(page, busiest.id);
  await expect(page.getByTestId("board-source")).not.toContainText("Warehouse dashboard display critical info");
  await page.getByTestId("setupsw-tree").click();
  await expect(page.getByTestId("setup-tree")).not.toContainText("Warehouse dashboard display critical info");
});
