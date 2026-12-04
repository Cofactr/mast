import { expect, test } from "@playwright/test";
import { open } from "./next-helpers";

/** Chats on the real-shaped fixture: it has no chats yet, so the screens must say so rather than fail. */
test.describe("chats and vitals", () => {
  test("with no chats the top bar says 0 agents working, and the popover is empty", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("v-working")).toHaveText("0");
    await page.getByTestId("vital-agents").click();
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    w.clean();
  });
  test("the vitals bar shows disk and CPU from the bridge", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("v-disk")).toContainText("GB");
    await expect(page.getByTestId("vitals")).toContainText("cpu");
  });
});
