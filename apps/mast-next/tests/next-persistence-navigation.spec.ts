import { expect, test } from "@playwright/test";
import { busiest, open, openProject, waitForNextApp } from "./next-helpers";

test("layers and pinned project tab survive reload in browser storage", async ({ page }) => {
  await open(page);
  await openProject(page, busiest.id);
  await page.keyboard.press("p");
  await expect(page.getByTestId(`tab-project:${busiest.id}`)).toHaveAttribute("data-pinned", "true");
  await page.keyboard.press("l");
  const layer = page.getByTestId("layer-event-tail");
  const before = await layer.getAttribute("aria-checked");
  await layer.click();
  const after = before === "true" ? "false" : "true";
  await expect(layer).toHaveAttribute("aria-checked", after);
  await page.reload(); await waitForNextApp(page);
  await expect(page.getByTestId(`tab-project:${busiest.id}`)).toHaveAttribute("data-pinned", "true");
  await page.keyboard.press("l");
  await expect(layer).toHaveAttribute("aria-checked", after);
  const stored = await page.evaluate(() => ({ layers: localStorage.getItem("mast-next-layers"), tabs: localStorage.getItem("mast-next-tabs") }));
  expect(JSON.parse(stored.layers!).eventTail).toBe(after === "true");
  expect(stored.tabs).toContain(busiest.id);
});
