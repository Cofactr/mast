import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

async function start(page: Page, readOnlyOff: boolean) {
  await page.goto("/?bare=1");
  await expect(page.getByTestId("next-app")).toBeVisible();
  if (readOnlyOff) {
    await page.getByRole("button", { name: "Layers" }).click();
    const sw = page.getByTestId("read-only-switch");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toHaveAttribute("aria-busy", "false");
    await page.keyboard.press("Escape");
  }
  await page.getByTestId("tab-inbox").click();
  const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
  while (await closed.count()) await closed.first().click();
}
const card = (page: Page, id: string) => page.getByTestId("pane-inbox").locator(`[data-id=${id}]`);

test.describe("decisions behind the read-only switch (mock only)", () => {
  test("switch on: every decision is Decide in Mast, with no option buttons", async ({ page }) => {
    await start(page, false);
    await expect(card(page, "q-merge-docs").getByTestId("decide-q-merge-docs")).toHaveAttribute("href", /^mast:\/\//);
    await expect(page.locator("[data-testid^=option-]")).toHaveCount(0);
  });

  test("switch off: real options, first solid, Decide in Mast stays as a link", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    const c = card(page, "rev-d1");
    await expect(c.getByTestId("option-rev-d1-approved")).toHaveText("Approve");
    // only the focused card shows its first option in black
    await expect(c.getByTestId("option-rev-d1-approved")).not.toHaveClass(/primary/);
    await c.click();
    await expect(c.getByTestId("option-rev-d1-approved")).toHaveClass(/primary/);
    await expect(c.getByTestId("option-rev-d1-changesRequested")).not.toHaveClass(/primary/);
    await expect(c.getByTestId("decide-rev-d1")).toHaveAttribute("href", /^mast:\/\//);
    // a plain press sends, then the card leaves the inbox and sits in Done with the undo note
    await c.getByTestId("option-rev-d1-changesRequested").click();
    await expect(card(page, "rev-d1")).toHaveCount(0);
    await page.getByRole("button", { name: /^Done/ }).click();
    await expect(card(page, "rev-d1")).toContainText("Request changes");
    await expect(card(page, "rev-d1").getByRole("link", { name: "Undone? Decide in Mast" })).toBeVisible();
    w.clean();
  });

  test("a destructive first press asks again, and the second press resolves", async ({ page }) => {
    await start(page, true);
    const merge = card(page, "q-merge-docs").getByTestId("option-q-merge-docs-approved");
    await merge.click();
    await expect(merge).toHaveText("Press again to confirm");
    await merge.click();
    await expect(card(page, "q-merge-docs")).toHaveCount(0);
  });

  test("the confirmation lapses after five seconds", async ({ page }) => {
    await start(page, true);
    const merge = card(page, "q-merge-docs").getByTestId("option-q-merge-docs-approved");
    await merge.click();
    await expect(merge).toHaveText("Press again to confirm");
    await expect(merge).toHaveText("Merge", { timeout: 12000 });
  });

  test("a failure shows one plain line and keeps the card", async ({ page }) => {
    await start(page, true);
    const c = card(page, "q-preview");
    await c.locator("[data-testid^=option-q-preview-]").first().click();
    await expect(c.getByTestId("error-q-preview")).toHaveText("This request changed in Mast. Reload and try again.");
    await expect(card(page, "q-preview")).toHaveCount(1);
  });

  test("an answer needs a note before it can be sent", async ({ page }) => {
    await start(page, true);
    const answer = page.getByTestId("pane-inbox").locator("[data-testid$=-answered]").first();
    await expect(answer).toBeDisabled();
    const id = (await answer.getAttribute("data-testid"))!.replace(/^option-/, "").replace(/-answered$/, "");
    await card(page, id).getByLabel("Note").fill("Cases.");
    await expect(answer).toBeEnabled();
    await answer.click();
    await expect(card(page, id)).toHaveCount(0);
  });
});
