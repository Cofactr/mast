import { expect, test } from "@playwright/test";
import { open, setReadOnly } from "./next-helpers";

/** The Read-only switch on the real store: on by default, pending until the bridge accepts it, and it stays where it was put. */
test.describe("read-only", () => {
  test("it starts on, goes off when the bridge accepts, and on again", async ({ page }) => {
    await open(page);
    await setReadOnly(page, true);
    await page.getByRole("button", { name: "Layers" }).click();
    const sw = page.getByTestId("read-only-switch");
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toHaveAttribute("aria-busy", "false");
    await expect(page.getByText("Can decide here")).toBeVisible();
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await expect(sw).toHaveAttribute("aria-busy", "false");
  });
  test("the setting survives a reload", async ({ page }) => {
    await open(page);
    await setReadOnly(page, false);
    await page.reload();
    await expect(page.getByTestId("next-app")).toBeVisible();
    await expect(page.getByText("Can decide here")).toBeVisible();
    await setReadOnly(page, true);
  });
});
