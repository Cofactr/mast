import { expect, test } from "@playwright/test";
import { open } from "./next-helpers";

test("workflow builder explains steps and edits repeated tickets", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(`Builder ${crypto.randomUUID()}`);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  await expect(editor).toBeVisible();
  for (const kind of ["agent", "gate", "review", "code", "fanout", "wait", "end"]) {
    await expect(editor.getByTestId(`add-${kind}`)).toHaveAttribute("title", /.+/);
  }
  await expect(editor.getByTestId("wf-trigger")).toHaveAttribute("title", /.+/);
  await editor.getByTestId("add-agent").click();
  await editor.getByTestId("add-fanout").click();
  await expect(editor.getByTestId("step-help")).toContainText("each ticket");
  await editor.getByLabel("First repeated step").selectOption("agent-1");
  await editor.getByLabel("Concurrency").fill("4");
  await expect(editor.getByTestId("wf-group-fanout-1")).toBeVisible();
  const definition = await page.evaluate(async () => {
    const { getWf } = await import("/src/concepts/next/wf/store.ts");
    const state = getWf();
    return state.docs[state.active!].good;
  });
  expect(definition.nodes["fanout-1"].body.entry).toBe("agent-1");
  expect(definition.nodes["fanout-1"].concurrency).toBe(4);
  expect(definition.nodes["fanout-1"]).not.toHaveProperty("over");
  expect(definition.nodes["fanout-1"]).not.toHaveProperty("as");
  const bodyProblems = await page.evaluate(async () => {
    const { getWf, wf } = await import("/src/concepts/next/wf/store.ts");
    const name = getWf().active!;
    wf.connect(name, "start", "done", "fanout-1");
    return wf.problems(name).filter((problem) => problem.node === "agent-1" && problem.msg.includes("unreachable"));
  });
  expect(bodyProblems).toEqual([]);
  await page.screenshot({ path: info.outputPath("builder-after.png") });
});

test("dragging the trigger and connecting to an input", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(`Drag ${crypto.randomUUID()}`);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  const trigger = editor.getByTestId("wf-trigger");
  const before = (await trigger.boundingBox())!;
  await page.mouse.move(before.x + 25, before.y + 20);
  await page.mouse.down();
  await page.mouse.move(before.x + 55, before.y + 45, { steps: 5 });
  await page.mouse.up();
  expect((await trigger.boundingBox())!.x).toBeGreaterThan(before.x);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await editor.getByTestId("add-agent").click();
  const output = (await editor.getByTestId("port-start-done").boundingBox())!;
  const input = (await editor.getByTestId("input-agent-1").boundingBox())!;
  await page.mouse.move(output.x + output.width / 2, output.y + output.height / 2);
  await page.mouse.down();
  await page.mouse.move(input.x + input.width / 2, input.y + input.height / 2, { steps: 8 });
  await expect(editor.getByTestId("input-agent-1")).toHaveClass(/target/);
  await page.mouse.up();
  await expect(editor.locator('[data-edge="start.done"]')).toHaveCount(1);
  await editor.getByTestId("wn-start").click();
  await expect(editor.getByTestId("outsel-done")).toHaveValue("agent-1");
  await page.screenshot({ path: info.outputPath("connections-after.png") });
});

test("each kind has inspector help and editable agent and gate fields", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(`Help ${crypto.randomUUID()}`);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  for (const kind of ["agent", "gate", "review", "code", "fanout", "wait", "end"]) {
    await editor.getByTestId(`add-${kind}`).click();
    await expect(editor.getByTestId("step-help")).not.toBeEmpty();
  }
  await editor.getByTestId("wn-agent-1").click();
  await editor.getByTestId("insp-title").fill("Writer");
  await editor.getByTestId("insp-prompt").fill("Write the document.");
  await editor.getByTestId("wn-gate-1").click();
  await editor.getByLabel("Gate type").selectOption("choose");
  await editor.getByLabel("Ask", { exact: true }).fill("Choose a direction");
  await editor.getByTestId("inspector").evaluate((element) => { element.parentElement!.scrollTop = 0; });
  await page.screenshot({ path: info.outputPath("help-after.png") });
  const definition = await page.evaluate(async () => {
    const { getWf } = await import("/src/concepts/next/wf/store.ts");
    const state = getWf();
    return state.docs[state.active!].good;
  });
  expect(definition.nodes["agent-1"]).toMatchObject({ title: "Writer", prompt: "Write the document." });
  expect(definition.nodes["gate-1"]).toMatchObject({ tp: "choose", ask: { kind: "choose", text: "Choose a direction" } });
});
