import { expect, test } from "@playwright/test";

test("a shell startup failure is visible and Retry reports another failure", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__TAURI__", { value: { core: { invoke: async (command: string) => {
      if (command === "next_startup_error") return "Example startup failure";
      if (command === "next_retry_startup") throw "Example retry failure";
      throw "Unexpected command";
    } } } });
  });
  await page.goto("/");
  await expect(page.getByText("Mast Next couldn't start: Example startup failure")).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Mast Next couldn't start: Example retry failure")).toBeVisible();
});
