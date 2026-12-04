import { expect, test } from "@playwright/test";
import { watch } from "./helpers";

/** The mock serving only the contract, like the real bridge in slice 1: no workflow definitions, no evidence content. */
test.describe("contract only", () => {
  test("map, derived Board and evidence fall back without errors", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    await expect(page.getByTestId("live-map")).toBeVisible();
    await page.getByTestId("open-project-depot").click();
    await expect(page.getByTestId("workflow-unavailable")).toContainText("Workflow definitions aren’t available from Mast yet");
    await expect(page.getByTestId("live-board")).toBeVisible();
    expect(await page.locator("[data-testid^=live-col-]").count()).toBeGreaterThan(2);
    await page.locator("[data-testid^=live-item-] button", { hasText: "Details" }).first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "live");
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\/open\//);
    await expect(page.getByTestId("tab-library:northwind")).toHaveCount(0);
    w.clean();
  });
});
