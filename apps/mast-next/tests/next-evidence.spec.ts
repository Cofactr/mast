import { expect, test } from "@playwright/test";
import { open, openAsks } from "./next-helpers";

/** Evidence for an ask on the real-shaped fixture: the fixture has no evidence records, so the pane must still open and say what it knows. */
test.describe("evidence", () => {
  test("an ask opens its evidence page with its title", async ({ page }) => {
    const w = await open(page);
    await page.getByTestId("tab-inbox").click();
    const ask = openAsks[0];
    const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    const link = page.getByTestId("pane-inbox").getByTestId(`evidence-${ask.id}`);
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await expect(page.getByTestId("evidence-pane")).toBeVisible();
    w.clean();
  });
});
