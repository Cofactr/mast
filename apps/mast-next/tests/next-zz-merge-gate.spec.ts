import { expect, test, type Page } from "@playwright/test";
import { inboxOpen, open, scenario, setReadOnly, writable } from "./next-helpers";

const card = (page: Page, id: string) => page.getByTestId("pane-inbox").locator(`[data-id="${id}"]`);

/**
 * The destructive merge gate. Its file name sorts last on purpose: answering the gate resolves it, and the review spec reads the same
 * gate's evidence while it is still open.
 */
test.describe("destructive merge gate", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await setReadOnly(page, true);
  });
  test("the destructive merge gate asks for the same press twice, then the run goes on", async ({ page, request }) => {
    const sc = await scenario(request);
    const ask = sc.asks.find((x) => x.runId && !x.resolution && (x.destructive || x.options.some((o) => o.danger)))!;
    expect(ask, "the Cofactr scenario has a destructive merge gate").toBeTruthy();
    const opt = ask.options.find((o) => o.danger) ?? ask.options[0];
    await writable(page);
    await inboxOpen(page);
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
});
