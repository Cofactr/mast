import { test } from "@playwright/test";
import { open, palette } from "./helpers";

test.use({ viewport: { width: 1725, height: 890 } });
const shot = (page: import("@playwright/test").Page, name: string) => page.screenshot({ path: `screens/${name}.png` });

test("screenshots", async ({ page }) => {
  await open(page);
  await page.waitForTimeout(600);
  await shot(page, "01-map-all-projects");
  await page.getByTestId("vital-tokens").click();
  await shot(page, "02-usage-popover");
  await page.keyboard.press("Escape");
  await page.getByTestId("tab-inbox").click();
  await shot(page, "03-inbox-tab");
  await page.getByTestId("evidence-q-depot-choose-design-103").first().click();
  await shot(page, "04-evidence-mocks");
  await page.getByTestId("tab-map").click();
  await page.getByTestId("evidence-q-depot-review-109").first().click();
  await shot(page, "05-evidence-review");
  for (const [n, q] of [
    ["06-project-board", "Project: Depot dashboard"],
    ["08-chat", "DEP-4101 worker"],
    ["09-library", "Workflows: Northwind"],
  ] as const) {
    await palette(page, q);
    await page.waitForTimeout(300);
    await shot(page, n);
  }
  await palette(page, "Project: Depot dashboard");
  await page.getByTestId("wf-graph").click();
  await shot(page, "07-project-graph");
  await page.getByTestId("setupsw-prose").click();
  await shot(page, "10-workflow-prose");
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await shot(page, "11-command-palette");
});
