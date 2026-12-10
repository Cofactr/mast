import { expect, test, type Page } from "@playwright/test";
import { busiest, open, openProject } from "./next-helpers";

const prototypeMarkers = ["Northwind", "Depot", "printer", "Mast Dev", "Supplier quote", "a-coord", "watching, never approves"];

async function checkCopy(page: Page) {
  const copy = await page.locator("body").evaluate((body) => {
    const visible = [...body.querySelectorAll<HTMLElement>("*")].filter((el) => el.getClientRects().length > 0);
    return [body.innerText, ...visible.flatMap((el) => [el.title, el.getAttribute("aria-label") ?? ""])].join("\n");
  });
  for (const marker of prototypeMarkers) expect(copy.toLowerCase(), marker).not.toContain(marker.toLowerCase());
}

test("real-store screens contain no prototype markers", async ({ page }) => {
  await open(page);
  await checkCopy(page);
  for (const id of ["agents", "tokens", "disk", "cpu"]) {
    const button = page.getByTestId(`vital-${id}`);
    if (await button.isVisible()) { await button.click(); await checkCopy(page); await button.click(); }
  }
  await page.keyboard.press("Control+k");
  await checkCopy(page);
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByTestId("cmd-create-workflow").click();
  await expect(page.getByTestId("new-dialog")).toBeVisible();
  await checkCopy(page);
  await page.keyboard.press("Escape");
  await openProject(page, busiest.id);
  for (const view of ["wf-board", "wf-graph", "setupsw-tree", "setupsw-form", "setupsw-prose"]) {
    await page.getByTestId(view).click();
    await checkCopy(page);
  }
  await page.getByTestId("tab-inbox").click();
  await checkCopy(page);
});
