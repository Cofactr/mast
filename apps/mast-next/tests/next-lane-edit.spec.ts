import { expect, test } from "@playwright/test";
import { open } from "./next-helpers";

test("moving a workflow step recomputes the layout", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  const name = `Lane edit ${crypto.randomUUID()}`;
  await dialog.getByTestId("new-name").fill(name);
  await dialog.getByRole("button", { name: /Cofactr project · v/ }).first().click();
  await expect(dialog).toBeHidden();
  const editor = page.getByTestId("wf-editor");
  await expect(editor).toBeVisible();
  const graph = editor.getByTestId("lane-canvas");
  await expect(graph).toHaveAttribute("data-layout-ready", "true");
  await expect(graph.getByText("approved", { exact: true }).first()).toBeVisible();
  const order = () =>
    page.evaluate(async (name) => {
      const { getWf } = await import("/src/concepts/next/wf/store.ts");
      const { modelOf } = await import("/src/concepts/next/proj/model.ts");
      return modelOf(getWf().docs[name].good).body.map((step) => step.id);
    }, name);
  const before = await order();
  expect(before.length).toBeGreaterThan(1);
  const calls = Number(await graph.getAttribute("data-layout-calls"));
  const move = graph.locator('[data-testid^="move-later-"]:not([disabled])').first();
  const id = (await move.getAttribute("data-testid"))!.slice("move-later-".length);
  const index = before.indexOf(id);
  expect(index).toBeGreaterThanOrEqual(0);
  await move.click();
  await expect.poll(order).not.toEqual(before);
  await expect.poll(async () => Number(await graph.getAttribute("data-layout-calls"))).toBeGreaterThan(calls);
  const after = await order();
  expect(after[index + 1]).toBe(id);
});
