import { expect, test } from "@playwright/test";
import { open, watch } from "./helpers";

test.describe("code review, read-only", () => {
  test("a review shows the diff and agent findings; drafts stay here and sending is a link into Mast", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await page.getByTestId("evidence-q-depot-review-109").first().click();
    await expect(page.getByTestId("review-file-header")).toBeVisible();
    await expect(page.getByTestId("ev-pr")).toBeVisible();
    await page.getByTestId("finding-accept-0").click();
    await page.getByTestId("review-line-10").click();
    await page.getByLabel("Comment", { exact: true }).fill("Show the unavailable printer.");
    await page.getByTestId("review-save").click();
    await expect(page.getByText("Show the unavailable printer.")).toBeVisible();
    await expect(page.getByText("Drafts stay in this window")).toBeVisible();
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\/open\//);
    w.clean();
  });

  test("keyboard: j and k move between files", async ({ page }) => {
    await open(page);
    await page.getByTestId("evidence-q-depot-review-109").first().click();
    const first = await page.getByTestId("review-file-header").innerText();
    await page.keyboard.press("j");
    await expect(page.getByTestId("review-file-header")).not.toHaveText(first);
    await page.keyboard.press("k");
    await expect.poll(() => page.getByTestId("review-file-header").innerText()).toBe(first);
  });
});
