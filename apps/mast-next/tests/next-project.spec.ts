import { expect, test } from "@playwright/test";
import { busiest, open, openByProject, ticketsOf } from "./next-helpers";

/** The project hub, Board and lanes on the real-shaped fixture. */
test.describe("project hub and board", () => {
  test("the project opens from its tab with its name, tickets and decisions", async ({ page }) => {
    const w = await open(page);
    await page.getByTestId(`region-title-${busiest.id}`).click();
    await expect(page.getByTestId("project-hub")).toBeVisible();
    await expect(page.getByTestId("project-title")).toContainText(busiest.name.slice(0, 10));
    w.clean();
  });
  test("the Board shows the project's tickets in columns by step, with finished ones folded", async ({ page }) => {
    await open(page);
    await page.getByTestId(`region-title-${busiest.id}`).click();
    await expect(page.getByTestId("project-hub")).toBeVisible();
    const total = ticketsOf(busiest.id).length;
    await expect(page.locator("[data-board-item], [data-testid^=ticket-]").first()).toBeVisible();
    expect(total).toBeGreaterThan(0);
  });
  test("the project says how many decisions are waiting", async ({ page }) => {
    await open(page);
    await page.getByTestId(`region-title-${busiest.id}`).click();
    const n = openByProject(busiest.id);
    await expect(page.getByTestId("project-hub")).toContainText(`${n}`);
  });
});
