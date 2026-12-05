import { expect, test } from "@playwright/test";
import { open, palette, watch } from "./helpers";

test.describe("workflow library, read-only", () => {
  test("the Northwind library lists its workflows and rules; the Mast library is separate", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await palette(page, "Workflows: Northwind");
    await expect(page.getByTestId("library-page")).toHaveAttribute("data-space", "northwind");
    await expect(page.getByTestId("space-rules").locator("li")).toHaveCount(3);
    const rows: Record<string, string[]> = {
      project: ["Project", "a Linear project", "v4", "used by 4 projects"],
      "one-off-ticket": ["One-off ticket", "a Linear ticket", "v1", "not used yet"],
      question: ["Question", "a question you type", "v1", "not used yet"],
      "review-pr": ["Review someone’s PR", "a GitHub review request", "v1", "not used yet"],
    };
    for (const [id, parts] of Object.entries(rows)) for (const t of parts) await expect(page.getByTestId(`lib-row-${id}`)).toContainText(t);
    // triggers and skills are not shown in this version
    await expect(page.getByTestId("lib-triggers")).toHaveCount(0);
    await page.getByTestId("lib-row-project").click();
    await expect(page.getByTestId("lib-banner")).toContainText("Northwind project");
    await expect(page.getByTestId("workflow-views")).toBeVisible();
    await palette(page, "Workflows: Mast");
    await expect(page.getByTestId("library-page")).toHaveAttribute("data-space", "mast");
    await expect(page.getByTestId("lib-row-mast-dev")).toContainText("Mast Dev");
    await expect(page.getByTestId("lib-row-github-issues")).toContainText("GitHub issues");
    w.clean();
  });

  test("a project shows which workflow version it is on, and a library workflow cannot be edited here", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await palette(page, "Project: Supplier quotes");
    await expect(page.getByTestId("proj-version")).toHaveText("Northwind project v3");
    await expect(page.getByTestId("proj-newer")).toHaveText("v4 available");
    await expect(page.getByTestId("proj-upgrade")).toHaveCount(0);
    await page.getByTestId("tab-map").click();
    await palette(page, "Workflows: Northwind");
    await page.getByTestId("lib-row-question").click();
    await page.getByTestId("edview-prose").click();
    await expect(page.getByTestId("prose-text")).toHaveJSProperty("isContentEditable", false);
    await expect(page.getByTestId("draft-it")).toHaveCount(0);
    w.clean();
  });
});


test("walkthrough setup and library do not request stored workflows", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/next\/projects\/[^/]+\/workflow(?:\?|$)/.test(request.url())) requests.push(request.url());
  });
  await open(page);
  await palette(page, "Project: Depot dashboard");
  await page.getByTestId("setupsw-tree").click();
  await expect(page.getByTestId("setup-tree")).toBeVisible();
  await palette(page, "Workflows: Northwind");
  await page.getByTestId("lib-row-project").click();
  await expect(page.getByTestId("workflow-views")).toBeVisible();
  expect(requests).toEqual([]);
});
