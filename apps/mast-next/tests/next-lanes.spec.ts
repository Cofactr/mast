import { expect, test } from "@playwright/test";
import { busiest, open, openProject, richest, scenario } from "./next-helpers";

/** The workflow lanes on the Cofactr scenario: the project's own workflow drives the Board's columns, the Graph and the Map. */
test.describe("workflow lanes", () => {
  test("tickets waiting at a step sit in that step's row on the Board", async ({ page, request }) => {
    const sc = await scenario(request);
    const waiting = sc.tickets.filter((t) => t.nodeId && t.status !== "done");
    expect(waiting.length).toBeGreaterThan(0);
    const w = await open(page);
    await openProject(page, busiest.id);
    for (const t of waiting) await expect(page.getByTestId(`row-${t.id}`)).toBeVisible();
    w.clean();
  });
  test("the Graph draws the project's workflow from the store", async ({ page, request }) => {
    const sc = await scenario(request);
    const def = richest(sc);
    await open(page);
    await openProject(page, busiest.id);
    await page.getByTestId("wf-graph").click();
    const start = def.nodes[def.start]?.title;
    expect(start).toBeTruthy();
    await expect(page.getByTestId("project-hub")).toContainText(start!);
  });
  test("the Map draws the same workflow's steps in the project's region", async ({ page, request }) => {
    const sc = await scenario(request);
    const def = richest(sc);
    await open(page);
    const first = def.start;
    await expect(page.getByTestId(`node-flow-${busiest.id}-${first}`)).toHaveCount(1);
  });
  test("the project's decision count matches the asks it has open", async ({ page, request }) => {
    const sc = await scenario(request);
    const open_ = sc.asks.filter((a) => !a.resolution).length;
    await open(page);
    await openProject(page, busiest.id);
    await expect(page.getByTestId("project-need")).toContainText(`${open_} decision`);
  });
});
