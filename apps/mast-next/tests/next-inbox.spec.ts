import { expect, test, type Page } from "@playwright/test";
import { busiest, fixture, open, openAsks, openByProject, setReadOnly, writable } from "./next-helpers";

/** The Inbox on the real-shaped fixture: counts, grouping and answering an ask on the bridge's own store. */
const card = (page: Page, id: string) => page.getByTestId("pane-inbox").locator(`[data-id="${id}"]`);
async function expandAll(page: Page) {
  await page.getByTestId("tab-inbox").click();
  const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
  while (await closed.count()) await closed.first().click();
}

test.describe("inbox", () => {
  // the bridge keeps Read-only across page loads, so each test starts from the default and leaves it there
  test.beforeEach(async ({ page }) => {
    await open(page);
    await setReadOnly(page, true);
  });
  test("the badge counts every open ask in the store", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("panel-badge")).toHaveText(String(openAsks.length));
    await expect(page.getByTestId("v-waiting")).toHaveText(String(openAsks.length));
    w.clean();
  });
  test("asks are grouped by project, with the busiest project's count", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    const group = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"]', { hasText: busiest.name });
    await expect(group.first()).toContainText(String(openByProject(busiest.id)));
  });
  test("read-only: a decision is a link into Mast, with no option buttons", async ({ page }) => {
    await open(page);
    await expandAll(page);
    await expect(page.locator("[data-testid^=option-]")).toHaveCount(0);
  });
  test("with Read-only off, an option answers the ask and the card leaves the open list", async ({ page }) => {
    await open(page);
    await writable(page);
    await expandAll(page);
    // from a project other than the busiest, so the counts the other specs check stay as they are
    const ask = openAsks.find(
      (a) => a.projectId !== busiest.id && !a.destructive && a.options.length > 0 && !a.options.some((o) => o.danger),
    )!;
    const c = card(page, ask.id);
    await c.scrollIntoViewIfNeeded();
    await c.click();
    await c.getByTestId(`option-${ask.id}-${ask.options[0].key}`).click();
    await expect(card(page, ask.id)).toHaveCount(0);
    await expect(page.getByTestId("panel-badge")).toHaveText(String(openAsks.length - 1));
  });
  test("a destructive ask asks for the same press twice, then answers", async ({ page }) => {
    await open(page);
    await writable(page);
    await expandAll(page);
    const ask = openAsks.find((a) => a.destructive || a.options.some((o) => o.danger));
    test.skip(!ask, "the fixture has no destructive ask");
    const opt = ask!.options.find((o) => o.danger) ?? ask!.options[0];
    const c = card(page, ask!.id);
    await c.scrollIntoViewIfNeeded();
    await c.click();
    const b = c.getByTestId(`option-${ask!.id}-${opt.key}`);
    await b.click();
    await expect(b).toHaveText("Press again to confirm");
    await b.click();
    await expect(card(page, ask!.id)).toHaveCount(0);
  });
  test("every ask in the fixture appears once", async () => {
    expect(new Set(fixture.asks.map((a) => a.id)).size).toBe(fixture.asks.length);
  });
});
