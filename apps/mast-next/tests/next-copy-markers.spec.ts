import { expect, test, type Page } from "@playwright/test";
import { busiest, open, openProject, scenario } from "./next-helpers";

const prototypeMarkers = ["Northwind", "Depot", "printer", "Mast Dev", "Supplier quote", "a-coord", "watching, never approves"];

async function checkCopy(page: Page) {
  const copy = await page.locator("body").evaluate((body) => {
    const visible = [...body.querySelectorAll<HTMLElement>("*")].filter((el) => el.getClientRects().length > 0);
    return [body.innerText, ...visible.flatMap((el) => [el.title, el.getAttribute("aria-label") ?? ""])].join("\n");
  });
  for (const marker of prototypeMarkers) expect(copy.toLowerCase(), marker).not.toContain(marker.toLowerCase());
}

test("real-store screens contain no prototype markers", async ({ page, request }) => {
  const sc = await scenario(request);
  const chat = sc.chats[0];
  expect(chat).toBeDefined();
  await open(page);
  await checkCopy(page);
  for (const id of ["agents", "tokens", "disk", "cpu"]) {
    const button = page.getByTestId(`vital-${id}`);
    if (await button.isVisible()) { await button.click(); await checkCopy(page); await button.click(); }
  }
  await page.getByTestId("layers-btn").click();
  await checkCopy(page);
  await page.getByTestId("layers-btn").click();
  await page.keyboard.press("Control+k");
  await checkCopy(page);
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByTestId("cmd-create-workflow").click();
  await expect(page.getByTestId("new-dialog")).toBeVisible();
  await checkCopy(page);
  await page.keyboard.press("Escape");
  await openProject(page, busiest.id);
  for (const view of ["wf-board", "setupsw-tree", "setupsw-form", "setupsw-prose"]) {
    await page.getByTestId(view).click();
    await checkCopy(page);
  }
  await page.getByTestId("tab-inbox").click();
  await checkCopy(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Workflows");
  await page.getByTestId("cmd-lib-store").click();
  await expect(page.getByTestId("library-page")).toBeVisible();
  await checkCopy(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  await expect(page.getByTestId("pane-chat")).toBeVisible();
  await checkCopy(page);
});

// next-lane-layout owns the Graph's prototype coordinator fallback.
test.fixme("Graph contains no prototype markers (next-lane-layout)", async ({ page }) => {
  await open(page);
  await openProject(page, busiest.id);
  await page.getByTestId("wf-graph").click();
  await checkCopy(page);
});
