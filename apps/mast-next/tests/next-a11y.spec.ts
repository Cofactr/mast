import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { busiest, open, openProject } from "./next-helpers";

/** Every axe rule, contrast included, on the real store's screens once they have settled. */
async function clean(page: Page, name: string) {
  await page.waitForTimeout(600);
  const r = await new AxeBuilder({ page }).analyze();
  const lines = r.violations.map(
    (v) =>
      `${v.id}: ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(" "))
        .join(" | ")}`,
  );
  expect(lines, `${name}\n${lines.join("\n")}`).toEqual([]);
}

test.describe("accessibility on the real-shaped fixture", () => {
  test("map, inbox, project hub, ⌘K and the workers popover", async ({ page }) => {
    await open(page);
    await clean(page, "map");
    await page.getByTestId("tab-inbox").click();
    await clean(page, "inbox");
    await page.getByTestId("tab-map").click();
    await openProject(page, busiest.id);
    await clean(page, "project hub");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("palette")).toBeVisible();
    await clean(page, "⌘K");
    await page.keyboard.press("Escape");
    await page.getByTestId("vital-agents").click();
    await clean(page, "workers popover");
  });
  test("tabs: a tablist, tabs and a tabpanel with the right relations", async ({ page }) => {
    await open(page);
    await openProject(page, busiest.id);
    const tablist = page.getByRole("tablist").first();
    await expect(tablist).toBeVisible();
    // the project hub has its own view switcher with tabs; the app's tabs are the first tablist
    await expect(tablist.getByRole("tab", { selected: true })).toHaveCount(1);
    const panel = page.getByRole("tabpanel");
    await expect(panel).toBeVisible();
    const labelled = await panel.getAttribute("aria-labelledby");
    expect(labelled).toBeTruthy();
    await expect(page.locator(`[id="${labelled}"]`)).toHaveAttribute("aria-selected", "true");
  });
});
