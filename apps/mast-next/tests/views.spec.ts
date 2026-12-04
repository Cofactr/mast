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
      await expect(page.getByTestId("prose-text")).toHaveText(new RegExp(`The step is ‘${title}’\\.`));
      await expect(page.getByTestId("prose-text")).toHaveJSProperty("isContentEditable", false);
      await page.getByTestId("wf-graph").click();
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

  test("Prose is the workflow module's text, with the managed block in a quiet fold", async ({ page }) => {
    await open(page);
    await palette(page, "Project: Depot dashboard");
    await page.getByTestId("setupsw-prose").click();
    const text = await page.getByTestId("prose-text").innerText();
    expect(text).toMatch(/^This workflow is called ‘/);
    expect(text).toContain("After ‘");
    await expect(page.getByTestId("managed-fold")).not.toHaveAttribute("open", "");
    await page.getByTestId("managed-fold").locator("summary").click();
    const managed = await page.getByTestId("managed-text").innerText();
    expect(managed).toContain("<!-- BEGIN MAST WORKFLOW -->");
    expect(managed).toContain(text.trim().split("\n")[0]);
    expect(managed).toContain("<!-- END MAST WORKFLOW -->");
  });

  test("the Problems panel says what the workflow module's validator finds, in plain words", async ({ page }) => {
    await open(page);
    const problems = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __wf: { wf: { patchNode: (n: string, id: string, p: object) => void; problems: (n: string) => { msg: string }[] } };
        }
      ).__wf.wf;
      const before = api.problems("northwind-project").length;
      api.patchNode("northwind-project", "design", { outcomes: ["missing"] });
      return { before, after: api.problems("northwind-project").map((p) => p.msg) };
    });
    expect(problems.before).toBe(0);
    expect(problems.after.some((m) => /has nowhere to go after ‘missing’\./.test(m))).toBe(true);
  });

  test("read-only views read as text, the orchestrator line appears once, no green label, Graph labels are at least 11 px", async ({
    page,
  }) => {
    await open(page);
    await palette(page, "Project: Depot dashboard");
    for (const view of ["tree", "form"]) {
      await page.getByTestId(`setupsw-${view}`).click();
      const bordered = await page
        .locator("[data-testid^=setup-] input, [data-testid^=setup-] select, [data-testid^=setup-] textarea")
        .evaluateAll(
          (els) =>
            els.filter((e) => getComputedStyle(e).borderTopColor !== "rgba(0, 0, 0, 0)" && getComputedStyle(e).borderTopWidth !== "0px")
              .length,
        );
      expect(bordered, view).toBe(0);
      expect(await page.getByText("Orchestrator:", { exact: false }).count(), view).toBeLessThanOrEqual(1);
    }
    await expect(page.locator(".pv-group small")).toHaveCount(0);
    await page.getByTestId("wf-graph").click();
    expect(await page.getByText("Orchestrator:", { exact: false }).count()).toBeLessThanOrEqual(1);
    const small = await page.locator("[data-testid=lane-canvas] *").evaluateAll((els) => {
      const z = Number((document.querySelector("[data-testid=lane-canvas]") as HTMLElement).dataset.zoom);
      return els.filter(
        (e) =>
          e.childNodes.length &&
          [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim()) &&
          parseFloat(getComputedStyle(e).fontSize) * z < 10.9,
      ).length;
    });
    expect(small).toBe(0);
  });
});
