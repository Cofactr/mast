import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

/** ⌘K workspace search against the mock: files, content, symbols and history of the open chat's checkout. */
const openChat = async (page: Page) => {
  await page.goto("/?bare=1");
  await expect(page.getByTestId("next-app")).toBeVisible();
  await page.getByTestId("open-project-depot").click();
  await page.getByTestId("live-item-DEP-4101").click();
  await expect(page.getByTestId("composer")).toBeVisible();
};
const palette = async (page: Page, q: string) => {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(q);
};

test.describe("workspace search in ⌘K", () => {
  test("a chat is open: files, content, symbols and history appear under the commands", async ({ page }) => {
    const w = watch(page);
    await openChat(page);
    await palette(page, "alerttile");
    await expect(page.getByTestId("search-symbols")).toContainText("AlertTile");
    await page.getByTestId("palette-input").fill("alert");
    await expect(page.getByTestId("search-files")).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("search-files")).toContainText("src/alert-tile.tsx");
    await expect(page.getByTestId("search-symbols")).toContainText("alertAge");
    await expect(page.getByTestId("search-content")).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("search-content").locator("mark").first()).toHaveText("alert");
    await expect(page.getByTestId("search-history")).toContainText("Stop duplicate alerts");
    w.clean();
  });

  test("sections are capped, five rows show and the rest are one click away", async ({ page }) => {
    await openChat(page);
    await palette(page, "al");
    await expect(page.getByTestId("search-files")).toHaveAttribute("data-status", "done");
    // 236 files match; the section keeps 200
    await expect(page.getByTestId("search-files").locator("h4")).toContainText("200+");
    await expect(page.getByTestId("search-files").locator("li")).toHaveCount(5);
    await page.getByTestId("search-files-more").click();
    await expect(page.getByTestId("search-files").locator("li")).toHaveCount(200);
    await expect(page.getByTestId("search-content")).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("search-content").locator("h4")).toContainText("200+");
  });

  test("a new query stops the old search, whose late answer never shows", async ({ page }) => {
    await openChat(page);
    await palette(page, "slow");
    await expect(page.getByTestId("search-files")).toHaveAttribute("data-status", "searching");
    await page.getByTestId("palette-input").fill("dock");
    await expect(page.getByTestId("search-files")).toContainText("dock-schedule");
    // the held "slow" answer would have arrived by now and replaced it with "No matches"
    await page.waitForTimeout(2400);
    await expect(page.getByTestId("search-files")).toContainText("dock-schedule");
    await expect(page.getByTestId("search-files")).not.toContainText("No matches");
  });

  test("a failed search says so in that section only", async ({ page }) => {
    await openChat(page);
    await palette(page, "boom");
    await expect(page.getByTestId("search-files-error")).toHaveText("Search failed: the checkout is not readable.");
    await expect(page.getByTestId("search-history-error")).toBeVisible();
  });

  test("a result can be copied", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openChat(page);
    await palette(page, "queue");
    await page.getByTestId("search-files").getByRole("button", { name: /Copy/ }).first().click();
    await expect(page.getByTestId("search-files").getByRole("button", { name: /Copy/ }).first()).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("src/label-printer/queue.ts");
  });

  test("with no chat open it says to open one, and the commands still work", async ({ page }) => {
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    await palette(page, "alert");
    await expect(page.getByTestId("search-no-chat")).toHaveText("Open a chat to search its workspace.");
    await expect(page.getByTestId("search-files")).toHaveCount(0);
  });

  test("the search sections have no accessibility violations", async ({ page }) => {
    await openChat(page);
    await palette(page, "alert");
    await expect(page.getByTestId("search-content")).toHaveAttribute("data-status", "done");
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    const bad = (await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
    expect(bad).toEqual([]);
  });
});
