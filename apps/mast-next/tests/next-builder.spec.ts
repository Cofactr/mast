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

test("saves a file version and attaches it", async ({ page, request }, info) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const title = `Saved builder ${crypto.randomUUID()}`;
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(title);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  await expect(editor).toContainText("The text you type when you start the run is stored as input");
  await page.screenshot({ path: info.outputPath("trigger-after.png") });
  await editor.getByTestId("add-agent").click();
  await editor.getByTestId("wn-start").click();
  await editor.getByTestId("outsel-done").selectOption("agent-1");
  await editor.getByTestId("wn-agent-1").click();
  await editor.getByTestId("outsel-done").selectOption("done");
  await expect(editor.getByText("Unsaved changes")).toBeVisible();
  await page.screenshot({ path: info.outputPath("save-after.png") });
  await editor.getByTestId("insp-title").focus();
  await page.keyboard.press("Control+s");
  const saved = page.getByRole("dialog", { name: "Workflow saved" });
  await expect(saved).toBeVisible();
  const library = await (await request.get(`${process.env.MAST_NEXT_TEST_BRIDGE}/next/workflows`, { headers: { Origin: process.env.MAST_NEXT_TEST_VITE! } })).json();
  const workflow = library.workflows.find((entry: { name: string }) => entry.name === title);
  expect(library.versions.filter((entry: { workflowId: string }) => entry.workflowId === workflow.id)).toHaveLength(2);
  await saved.getByRole("button", { name: "Use this version on a project…" }).click();
  const picker = saved.getByTestId("library-page");
  await picker.getByRole("combobox", { name: "Project", exact: true }).selectOption({ index: 1 });
  await picker.getByRole("button", { name: "Preview" }).click();
  await picker.getByRole("button", { name: "Attach version" }).click();
  await expect(picker.getByRole("dialog", { name: "Preview workflow upgrade" })).toHaveCount(0);
  await saved.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByTestId(`close-wf:${title}`).click();
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Workflows");
  await page.getByText("Workflows", { exact: true }).first().click();
  const latest = library.versions.filter((entry: { workflowId: string }) => entry.workflowId === workflow.id).at(-1);
  await page.getByTestId(`lib-version-${latest.id}`).getByRole("button", { name: "Open file" }).click();
  await expect(page.getByTestId("wf-editor").getByTestId("wn-agent-1")).toBeVisible();
  await expect(page.getByTestId("wf-editor").getByText("Unsaved changes")).toHaveCount(0);
  await page.getByTestId("wf-editor").focus();
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("dialog", { name: "Workflow saved" })).toHaveCount(0);
});

test("choose gate exposes named outcomes", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(`Choices ${crypto.randomUUID()}`);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  await editor.getByTestId("add-gate").click();
  await editor.getByLabel("Gate type").selectOption("choose");
  await editor.getByLabel("Choices (comma separated)").fill("red, blue");
  await editor.getByLabel("Choices (comma separated)").blur();
  await expect(editor.getByTestId("port-gate-1-red")).toBeVisible();
  await expect(editor.getByTestId("port-gate-1-blue")).toBeVisible();
  await page.screenshot({ path: info.outputPath("choices-after.png") });
  await editor.getByLabel("Gate type").selectOption("approve");
  await expect(editor.getByTestId("port-gate-1-approved")).toBeVisible();
});

test("closing a dirty pinned file asks before discarding", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New workflow");
  await page.getByText("New workflow", { exact: true }).first().click();
  const title = `Discard ${crypto.randomUUID()}`;
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByTestId("new-name").fill(title);
  await dialog.getByTestId("preset-blank").click();
  const editor = page.getByTestId("wf-editor");
  await editor.getByTestId("add-agent").click();
  const tab = page.getByTestId(`tab-wf:${title}`).getByRole("tab");
  await tab.focus();
  await page.keyboard.press("p");
  page.once("dialog", (prompt) => void prompt.dismiss());
  await page.keyboard.press("Delete");
  await expect(editor).toBeVisible();
  await tab.focus();
  page.once("dialog", (prompt) => void prompt.accept());
  await page.keyboard.press("Delete");
  await expect(editor).toHaveCount(0);
});
