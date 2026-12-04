import { expect, test } from "@playwright/test";
import { watch } from "./helpers";

/** A project that carries its definition drives the Board columns and the four workflow views; one that does not keeps its derived columns. */
test.describe("definition-driven project views (mock project with a definition)", () => {
  test("Board columns come from the definition, items land by their status, the rest is Other, and Done stays folded", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-quotes").click();
    const heads = await page
      .locator("[data-testid^=live-col-]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("live-col-", "")));
    expect(heads.slice(0, 4)).toEqual(["Design", "Build", "Open PR?", "Review"]);
    await expect(page.getByTestId("live-item-QTE-11").locator("xpath=ancestor::div[contains(@data-testid,'live-cell-')]")).toHaveAttribute(
      "data-testid",
      /-Build$/,
    );
    // the step the engine recorded wins over the status text: QTE-12 says "implement" but its step is review
    await expect(page.getByTestId("live-item-QTE-12").locator("xpath=ancestor::div[contains(@data-testid,'live-cell-')]")).toHaveAttribute(
      "data-testid",
      /-Review$/,
    );
    // without a recorded step the status text still places the card, and the card says so quietly
    await expect(page.getByTestId("live-item-QTE-13").locator("xpath=ancestor::div[contains(@data-testid,'live-cell-')]")).toHaveAttribute(
      "data-testid",
      /-Build$/,
    );
    await expect(page.getByTestId("step-unset-QTE-13")).toHaveText("Step not set");
    await expect(page.getByTestId("step-unset-QTE-11")).toHaveCount(0);
    await expect(page.getByTestId("live-col-other")).toBeVisible();
    await expect(page.getByTestId("live-item-QTE-14").locator("xpath=ancestor::div[contains(@data-testid,'live-cell-')]")).toHaveAttribute(
      "data-testid",
      /-other$/,
    );
    w.clean();
  });

  test("Graph, Tree, Form and Prose render the definition", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-quotes").click();
    await page.getByTestId("live-view-graph").click();
    await expect(page.getByTestId("wf-editor")).toBeVisible();
    await page.getByTestId("live-view-tree").click();
    await expect(page.getByTestId("setup-tree")).toBeVisible();
    await page.getByTestId("live-view-form").click();
    await expect(page.getByTestId("setup-form")).toBeVisible();
    await page.getByTestId("live-view-prose").click();
    await expect(page.getByTestId("prose-text")).toHaveText(/^This workflow is called ‘/);
    await expect(page.getByTestId("managed-fold")).toBeVisible();
    await page.getByTestId("live-view-board").click();
    await expect(page.getByTestId("live-board")).toBeVisible();
    w.clean();
  });

  test("problems the bridge reports are shown in plain words", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-portal").click();
    await expect(page.getByTestId("workflow-problems")).toContainText("1 problem in this workflow");
    await page.getByTestId("workflow-problems").locator("summary").click();
    await expect(page.getByTestId("workflow-problems")).toContainText("a copy of an older version of its template");
  });

  test("a project without a definition keeps its derived columns and has no view switcher", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-depot").click();
    await expect(page.getByTestId("live-col-needs")).toBeVisible();
    await expect(page.getByTestId("live-views")).toHaveCount(0);
    await expect(page.getByTestId("workflow-problems")).toHaveCount(0);
  });

  test("the header names the workflow, its version, a newer version and its own changes", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-quotes").click();
    await expect(page.getByTestId("workflow-version")).toHaveText("Northwind project v3 · v4 available · has its own changes");
    await page.getByTestId("tab-map").click();
    await page.getByTestId("open-project-portal").click();
    await expect(page.getByTestId("workflow-version")).toHaveText("GitHub issues project v1");
  });
});
