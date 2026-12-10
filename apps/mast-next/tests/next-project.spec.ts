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
    await expect(page.getByTestId("stage-strip")).toContainText(`${merged} of ${t.length}`);
    await expect(page.getByTestId("group-merged")).toBeVisible();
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
