import { expect, test } from "@playwright/test";
import { busiest, open, openProject } from "./next-helpers";

/** The keyboard model on the real store. */
test.describe("keyboard", () => {
  test("arrow keys move between tabs; P pins and Delete closes the focused tab", async ({ page }) => {
    await open(page);
    await openProject(page, busiest.id);
    const tab = page.getByTestId(`tab-project:${busiest.id}`);
    await expect(tab).toBeVisible();
    await page.getByTestId("tab-map").getByRole("tab").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("p");
    await expect(tab).toHaveAttribute("data-pinned", "true");
    await page.keyboard.press("p");
    await expect(tab).toHaveAttribute("data-pinned", "false");
    await tab.getByRole("tab").focus();
    await page.keyboard.press("Delete");
    await expect(tab).toHaveCount(0);
  });
  test("Escape closes only the top-most layer", async ({ page }) => {
    await open(page);
    await page.getByTestId("vital-agents").click();
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("palette")).toHaveCount(0);
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("workers-popover")).toHaveCount(0);
  });
  test("⌘K moves with the arrow keys and Ctrl+N and Ctrl+P, and Enter opens the row", async ({ page }) => {
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const rows = page.getByRole("option");
    await expect(rows.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+n");
    await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+p");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("palette")).toHaveCount(0);
  });
  test("J and K move through the Inbox cards", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    const cards = page.getByTestId("pane-inbox").getByTestId("inbox-item");
    await page.getByTestId("pane-inbox").locator("[tabindex]").first().focus();
    await page.keyboard.press("j");
    const first = await cards.evaluateAll((e) =>
      e.findIndex((x) => x.getAttribute("aria-selected") === "true" || x.classList.contains("sel")),
    );
    await page.keyboard.press("j");
    const second = await cards.evaluateAll((e) =>
      e.findIndex((x) => x.getAttribute("aria-selected") === "true" || x.classList.contains("sel")),
    );
    expect(second).toBeGreaterThan(first);
    await page.keyboard.press("k");
    const back = await cards.evaluateAll((e) =>
      e.findIndex((x) => x.getAttribute("aria-selected") === "true" || x.classList.contains("sel")),
    );
    expect(back).toBe(first);
  });
});
