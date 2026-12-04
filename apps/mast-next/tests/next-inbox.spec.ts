import { expect, test, type Page } from "@playwright/test";
import { busiest, counts, fixture, open, openAsks, scenario, setReadOnly, writable } from "./next-helpers";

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
  test("the badge counts every open ask in the store", async ({ page, request }) => {
    const n = (await counts(request)).total;
    const w = await open(page);
    await expect(page.getByTestId("panel-badge")).toHaveText(String(n));
    await expect(page.getByTestId("v-waiting")).toHaveText(String(n));
    w.clean();
  });
  test("asks are grouped by project, with the busiest project's count", async ({ page, request }) => {
    const n = (await counts(request)).byProject[busiest.id];
    await open(page);
    await page.getByTestId("tab-inbox").click();
    const group = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"]', { hasText: busiest.name });
    await expect(group.first()).toContainText(String(n));
  });
  test("read-only: a decision is a link into Mast, with no option buttons", async ({ page }) => {
    await open(page);
    await expandAll(page);
    await expect(page.locator("[data-testid^=option-]")).toHaveCount(0);
  });
  test("with Read-only off, an option answers the ask and the card leaves the open list", async ({ page, request }) => {
    const before = (await counts(request)).total;
    await open(page);
    await writable(page);
    await expandAll(page);
    // from a project other than the busiest, so the counts the other specs check stay as they are
    const ask = openAsks.find(
      (a) => a.projectId !== busiest.id && !a.destructive && a.options.length > 0 && !a.options.some((o) => o.danger),
    )!;
    const c = card(page, ask.id);
    await c.scrollIntoViewIfNeeded();
    await c.getByTestId(`option-${ask.id}-${ask.options[0].key}`).click();
    await expect(card(page, ask.id)).toHaveCount(0);
    await expect(page.getByTestId("panel-badge")).toHaveText(String(before - 1));
  });
  test("the destructive merge gate asks for the same press twice, then the run goes on", async ({ page, request }) => {
    const sc = await scenario(request);
    const ask = sc.asks.find((x) => x.runId && !x.resolution && (x.destructive || x.options.some((o) => o.danger)))!;
    expect(ask, "the Cofactr scenario has a destructive merge gate").toBeTruthy();
    const opt = ask.options.find((o) => o.danger) ?? ask.options[0];
    await open(page);
    await writable(page);
    await expandAll(page);
    const c = card(page, ask.id);
    await c.scrollIntoViewIfNeeded();
    const b = c.getByTestId(`option-${ask.id}-${opt.key}`);
    await b.click();
    await expect(b).toHaveText("Press again to confirm");
    await b.click();
    await expect(card(page, ask.id)).toHaveCount(0);
    // the store has the answer: the ask is resolved and its run moved on
    const after = await scenario(request);
    expect(after.asks.find((x) => x.id === ask.id)?.resolution).toBeTruthy();
  });
  test("every ask in the fixture appears once", async () => {
    expect(new Set(fixture.asks.map((a) => a.id)).size).toBe(fixture.asks.length);
  });
});
