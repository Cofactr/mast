import { expect, test } from "@playwright/test";
import { open } from "./next-helpers";

test("searches the selected chat's checkout and clears results when the query changes", async ({page}) => {
  await open(page);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Build the ticket");
  await page.locator('[data-testid^="cmd-chat-"]').filter({hasText:"Build the ticket"}).first().click();
  await expect(page.getByTestId("pane-chat")).toBeVisible();
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("example");
  await expect(page.getByTestId("search-files")).toHaveAttribute("data-status","done");
  await expect(page.getByTestId("search-files")).toContainText("example.txt");
  await page.getByTestId("palette-input").fill("no-such-search-result-48372");
  await expect(page.getByTestId("search-files")).toHaveAttribute("data-status","done");
  await expect(page.getByTestId("search-files")).toContainText("No matches.");
});
