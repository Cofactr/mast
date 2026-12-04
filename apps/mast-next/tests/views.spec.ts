import { expect, test } from "@playwright/test";
import { open, palette, watch } from "./helpers";

const SHAPES = [
  { id: "depot", open: "Depot dashboard", rename: "implement", graph: "review" },
  { id: "portal", open: "Supplier portal", rename: "ci", graph: "review-branch" },
  { id: "mast", open: "Mast Dev", rename: "work", graph: "ready" },
];

test.describe("four views of one workflow, read-only", () => {
  for (const S of SHAPES) {
    test(`${S.id}: Tree, Form, Prose and Graph show the same step, and none can be edited`, async ({ page }) => {
      const w = watch(page);
      await open(page);
      await palette(page, `Project: ${S.open}`);
      await page.getByTestId("setupsw-tree").click();
      await expect(page.getByTestId("setup-tree")).toBeVisible();
      const title = await page.getByTestId(`name-${S.rename}`).inputValue();
      expect(title.length).toBeGreaterThan(2);
      await expect(page.getByTestId(`name-${S.rename}`)).toBeDisabled();
      const graphTitle = await page.getByTestId(`name-${S.graph}`).inputValue();
      await page.getByTestId("setupsw-form").click();
      await expect(page.getByTestId(`fname-${S.rename}`)).toHaveValue(title);
      await expect(page.getByTestId(`fname-${S.rename}`)).toBeDisabled();
      await page.getByTestId("setupsw-prose").click();
      await expect(page.getByTestId("prose-text")).toHaveValue(new RegExp(`${title}:`));
      await expect(page.getByTestId("prose-text")).toBeDisabled();
      await page.getByTestId("setupsw-graph").click();
      await expect(page.getByTestId("wf-editor")).toBeVisible();
      await expect(page.getByTestId(`wn-${S.graph}`).first()).toHaveAttribute("title", graphTitle);
      w.clean();
    });
  }

  test("a project's Graph tab is read-only too", async ({ page }) => {
    await open(page);
    await palette(page, "Project: Depot dashboard");
    await page.getByTestId("wf-graph").click();
    await expect(page.getByTestId("view-graph")).toHaveAttribute("data-edit", "false");
    await expect(page.getByTestId("wf-edit-toggle")).toHaveCount(0);
  });
});
