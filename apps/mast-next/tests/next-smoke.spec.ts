import { expect, test } from "@playwright/test";

/** Exploration: what the app shows on the real-shaped fixture. */
test("smoke: the app loads on the real store", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text().slice(0, 200)}`));
  await page.goto("/");
  await page.waitForTimeout(4000);
  console.log("ERRORS", JSON.stringify(errors.slice(0, 8)));
  console.log("TEXT", (await page.locator("body").innerText()).slice(0, 600).replace(/\n+/g, " | "));
  await page.screenshot({ path: "/tmp/mast-next-real/smoke.png" });
  await expect(page.getByTestId("next-app")).toBeVisible();
});
