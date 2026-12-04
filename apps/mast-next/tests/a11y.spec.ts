import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { open, palette } from "./helpers";

/** Every rule, including contrast, after the screen has settled. */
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

test.describe("accessibility (axe, all rules)", () => {
  test("mock screens: map, inbox, review, project, chat, ⌘K, workers popover", async ({ page }) => {
    await open(page);
    await clean(page, "map");
    await page.getByTestId("tab-inbox").click();
    await clean(page, "inbox tab");
    await page.getByTestId("evidence-q-depot-review-109").first().click();
    await clean(page, "review");
    await palette(page, "Project: Depot dashboard");
    await clean(page, "project");
    await palette(page, "DEP-4101 worker");
    await clean(page, "chat");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await clean(page, "palette");
    await page.keyboard.press("Escape");
    await page.getByTestId("vital-agents").click();
    await clean(page, "workers popover");
  });

  test("contract-only screens: map, Board, chat with cards, evidence", async ({ page }) => {
    await page.goto("/?bare=1");
    await clean(page, "live map");
    await page.getByTestId("open-project-depot").click();
    await clean(page, "live board");
    await page.getByTestId("tab-inbox").click();
    await page.getByTestId("pane-inbox").getByTestId("evidence-rev-d1").click();
    await clean(page, "live evidence");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    await clean(page, "live chat with cards");
  });
});

test.describe("tabs semantics", () => {
  test("tablist, tabs and a tabpanel with the right relations", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("tablist", { name: "Open tabs" })).toBeVisible();
    const tabs = page.getByRole("tab");
    expect(await tabs.count()).toBeGreaterThan(3);
    await expect(page.getByRole("tab", { name: "Map" })).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel");
    await expect(panel).toHaveAttribute("aria-labelledby", "tabbtn-map");
    await page.getByRole("tab", { name: /^Inbox/ }).click();
    await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "tabbtn-inbox");
    // only the active tab is in the tab order
    expect(await page.locator("[role=tab][tabindex='0']").count()).toBe(1);
  });
});
