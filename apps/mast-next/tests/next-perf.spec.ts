import { expect, test } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/** Real scale: the fixture has 944 tickets and 1,477 asks. The first screen and the main interactions stay quick. */
test("real-scale interactions are fast", async ({ page }) => {
  const t0 = Date.now();
  await open(page);
  const firstMs = Date.now() - t0;
  expect(fixture.tickets.length).toBeGreaterThan(900);
  expect(firstMs).toBeLessThan(5000);
  // The screen budget includes rendering each project's workflow label in its region header.
  // Count against the regions on screen: earlier specs in the same gate add projects to the shared fixture.
  const regions = await page.locator(".mn-real-region").count();
  expect(regions).toBeGreaterThanOrEqual(fixture.projects.length);
  await expect(page.locator(".mn-real-region .rg-head .rg-workflow")).toHaveCount(regions);
  const timed = async (testid: string) => {
    const t = await page.evaluate(
      (id) =>
        new Promise<number>((resolve) => {
          const s = performance.now();
          (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - s)));
        }),
      testid,
    );
    return t;
  };
  const inbox = await timed("tab-inbox");
  const map = await timed("tab-map");
  console.log(`first screen ${firstMs} ms, inbox tab ${Math.round(inbox)} ms, map tab ${Math.round(map)} ms`);
  expect(inbox).toBeLessThan(500);
  expect(map).toBeLessThan(500);
});

/** The retained-deletion fixture contains 1,000 entries across object types; only 20 are rendered. */
test("recently deleted palette stays within the interaction budget", async ({ page, request }) => {
  let recoveryReads = 0;
  page.on("request", (event) => { if (new URL(event.url()).pathname === "/next/recovery") recoveryReads++; });
  const startup = await request.get(`${process.env.MAST_NEXT_TEST_BRIDGE}/next/global`, { headers: { Origin: process.env.MAST_NEXT_TEST_VITE! } });
  expect((await startup.json()).deletedProjects).toBeUndefined();
  const response = await request.get(`${process.env.MAST_NEXT_TEST_BRIDGE}/next/recovery`, { headers: { Origin: process.env.MAST_NEXT_TEST_VITE! } });
  const global = await response.json();
  expect(global.deletedProjects).toHaveLength(500);
  expect(global.deletedTickets.length + global.deletedChats.length + global.deletedWorkflows.length + global.deletedWorkflowVersions.length).toBe(500);
  await open(page);
  expect(recoveryReads).toBe(0);
  const paletteMs = await page.evaluate(() => new Promise<number>((resolve) => {
    const start = performance.now();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
  }));
  await expect(page.getByTestId("palette")).toBeVisible();
  await expect.poll(() => recoveryReads).toBe(1);
  expect(paletteMs).toBeLessThan(500);
  const deletedMs = await page.evaluate(() => new Promise<number>((resolve) => {
    const start = performance.now();
    (document.querySelector('[data-testid="cmd-recently-deleted"]') as HTMLElement).click();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
  }));
  await expect(page.getByTestId("recently-deleted")).toBeVisible();
  expect(deletedMs).toBeLessThan(500);
  console.log(`palette ${Math.round(paletteMs)} ms, recently deleted ${Math.round(deletedMs)} ms`);
  await expect(page.getByTestId("recently-deleted").locator('[data-testid^="deleted-"]')).toHaveCount(20);
  await page.getByLabel("Search deleted items").fill("499");
  await expect(page.getByTestId("deleted-project-fixture-deleted-499")).toBeVisible();
});


test("archived project search stays within the interaction budget", async ({ page }) => {
  await page.route("**/next/recovery", async (route) => {
    const response = await route.fetch();
    const recovery = await response.json();
    recovery.archivedProjects = Array.from({ length: 1000 }, (_, index) => ({ id: `archived-${index}`, name: `Archived project ${index}`, workflowId: "workflow", executionRoot: null }));
    await route.fulfill({ response, json: recovery });
  });
  await open(page);
  const recovery = page.waitForResponse((response) => new URL(response.url()).pathname === "/next/recovery");
  await page.keyboard.press("Control+k");
  await recovery;
  await expect(page.getByTestId("palette")).toBeVisible();
  await expect(page.locator('[data-testid^="cmd-unarchive-project:"]')).toHaveCount(0);
  await page.getByTestId("palette-input").fill("Archived project");
  await expect(page.locator('[data-testid^="cmd-unarchive-project:"]')).toHaveCount(20);
  const elapsed = await page.evaluate(() => new Promise<number>((resolve) => {
    const start = performance.now();
    const input = document.querySelector<HTMLInputElement>('[data-testid="palette-input"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "Archived project 999");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
  }));
  await expect(page.getByTestId("cmd-unarchive-project:archived-999")).toBeVisible();
  expect(elapsed).toBeLessThan(500);
});
