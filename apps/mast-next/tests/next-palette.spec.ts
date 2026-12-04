import { expect, test } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/** ⌘K on the real-shaped fixture. */
test.describe("command palette", () => {
  test("lists every project and opens one", async ({ page }) => {
    const w = await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const p = fixture.projects[0];
    await page.getByTestId("palette-input").fill(`Project: ${p.name.slice(0, 8)}`);
    await expect(page.getByTestId(`cmd-project:${p.id}`)).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("project-hub")).toBeVisible();
    w.clean();
  });
});
