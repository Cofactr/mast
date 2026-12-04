import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

const stats = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mnStream: { snapshots: number; patches: number; gaps: number } }).__mnStream);
async function readOnlyOff(page: Page) {
  await page.getByRole("button", { name: "Layers" }).click();
  const sw = page.getByTestId("read-only-switch");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Escape");
}
const inboxCard = (page: Page, id: string) => page.locator(`[data-testid=inbox-item][data-id=${id}]`);

test.describe("patch mode (mock)", () => {
  test("a full snapshot first, then patches update the views", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1&patch=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    await expect.poll(async () => (await stats(page)).snapshots).toBeGreaterThanOrEqual(1);
    const badge = page.getByTestId("panel-badge");
    const before = Number(await badge.innerText());
    await readOnlyOff(page); // the read-only change arrives as a patch
    await expect.poll(async () => (await stats(page)).patches).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("tab-inbox")).toBeVisible();
    const panel = page.getByTestId("inbox-panel-wrap");
    const closed = panel.locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    await panel.locator("[data-id=rev-d1]").getByTestId("option-rev-d1-changesRequested").click();
    await expect(inboxCard(page, "rev-d1")).toHaveCount(0);
    await expect(badge).toHaveText(String(before - 1));
    expect((await stats(page)).gaps).toBe(0);
    w.clean();
  });

  test("a gap re-subscribes for a full snapshot and the state stays right", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1&patch=1");
    await expect.poll(async () => (await stats(page)).snapshots).toBeGreaterThanOrEqual(1);
    await readOnlyOff(page);
    const panel = page.getByTestId("inbox-panel-wrap");
    const closed = panel.locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    await panel.locator("[data-id=rev-d1]").getByTestId("option-rev-d1-changesRequested").click();
    await expect(inboxCard(page, "rev-d1")).toHaveCount(0);
    const before = await stats(page);
    const count = Number(await page.getByTestId("panel-badge").innerText());
    await page.evaluate(() => (window as unknown as { __mockInjectGap: () => void }).__mockInjectGap());
    await expect.poll(async () => (await stats(page)).gaps).toBe(before.gaps + 1);
    await expect.poll(async () => (await stats(page)).snapshots).toBe(before.snapshots + 1);
    // the resolved decision stays gone, and later patches apply again
    await expect(page.getByTestId("panel-badge")).toHaveText(String(count));
    await panel.locator("[data-id=rev-d2]").getByTestId("option-rev-d2-changesRequested").click();
    await expect(inboxCard(page, "rev-d2")).toHaveCount(0);
    await expect(page.getByTestId("panel-badge")).toHaveText(String(count - 1));
    w.clean();
  });
});
