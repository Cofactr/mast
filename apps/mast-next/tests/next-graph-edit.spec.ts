import { expect, test } from "@playwright/test";
import { open, openProject, testBridge, testOrigin } from "./next-helpers";

const headers = { Origin: testOrigin };

test("edit a project graph, save a version, and use it", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
  const version = library.versions.find((item: { id: string }) => item.id === "cofactr-project-initial");
  const projectId = crypto.randomUUID();
  const created = await request.post(`${testBridge}/next/projects/create`, { headers, data: {
    projectId, name: `Graph edit ${projectId}`, executionRoot: "/private/tmp", workflowVersionId: version.id, operationId: crypto.randomUUID(),
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.keyboard.press("i");
  await page.getByTestId("wf-graph").click();
  await expect(page.getByTestId("lane-canvas")).toHaveAttribute("data-layout-ready", "true");
  await page.screenshot({ path: "/private/tmp/next-graph-edit-view.png" });
  await page.getByTestId("graph-edit").click();
  const editor = page.getByTestId("graph-editor");
  await expect(editor.getByTestId("lane-canvas")).toHaveAttribute("data-layout-ready", "true");
  const overlap = await editor.evaluate((root) => {
    const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const nodes = [...root.querySelectorAll(".lcn")];
    const controls = [...root.querySelectorAll(".graph-editor-bar, .graph-editor-panel, .lc-move")];
    const canvas = root.querySelector(".graph-editor-canvas")!.getBoundingClientRect();
    return controls.flatMap((control) => nodes.flatMap((node) => {
      const a = control.getBoundingClientRect(), n = node.getBoundingClientRect();
      const clipped = DOMRect.fromRect({ x: Math.max(n.left, canvas.left), y: Math.max(n.top, canvas.top), width: Math.max(0, Math.min(n.right, canvas.right) - Math.max(n.left, canvas.left)), height: Math.max(0, Math.min(n.bottom, canvas.bottom) - Math.max(n.top, canvas.top)) });
      return clipped.width && clipped.height && intersects(a, clipped) ? [`${control.className} / ${node.getAttribute("data-testid")}`] : [];
    }));
  });
  expect(overlap).toEqual([]);
  await page.screenshot({ path: "/private/tmp/next-graph-edit-edit.png" });
  const layoutCalls = Number(await editor.getByTestId("lane-canvas").getAttribute("data-layout-calls"));
  await editor.getByTestId("wn-planning").click();
  const title = editor.getByTestId("rename-planning");
  await title.fill("Planning revised");
  await title.press("Enter");
  await expect(editor.getByTestId("wn-planning")).toContainText("Planning revised");
  await expect.poll(async () => Number(await editor.getByTestId("lane-canvas").getAttribute("data-layout-calls"))).toBeGreaterThan(layoutCalls);
  const beforeSave = await (await request.get(`${testBridge}/next/projects/${projectId}/workflow`, { headers })).json();
  expect(beforeSave.effectiveDefinition.nodes.planning.title).not.toBe("Planning revised");
  await editor.press("Meta+z");
  await expect(editor.getByTestId("wn-planning")).toContainText("Planning");
  await editor.press("Meta+Shift+z");
  await expect(editor.getByTestId("wn-planning")).toContainText("Planning revised");
  await expect(editor.getByTestId("graph-save")).toBeEnabled();
  await editor.getByLabel("Target of plan_ready").selectOption("");
  await expect(editor.getByTestId("graph-save")).toBeDisabled();
  await expect(editor.getByTestId("graph-problems")).toBeVisible();
  await page.screenshot({ path: "/private/tmp/next-graph-edit-errors.png" });
  await editor.press("Meta+z");
  await expect(editor.getByTestId("graph-save")).toBeEnabled();
  await editor.press("Meta+s");
  await page.getByRole("dialog", { name: "Use workflow version" }).getByRole("button", { name: "Use this version" }).click();
  await expect(page.getByTestId("workflow-upgrade-preview")).toBeVisible();
  await page.getByRole("button", { name: "Confirm upgrade" }).click();
  await expect(page.getByTestId("workflow-upgrade-preview")).toHaveCount(0);
  const project = await (await request.get(`${testBridge}/next/projects/${projectId}/workflow`, { headers })).json();
  expect(project.versionId).not.toBe(version.id);
  expect(project.effectiveDefinition.nodes.planning.title).toBe("Planning revised");
});

test("create and delete a step, undo it, and discard the draft", async ({ page, request }) => {
  const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
  const version = library.versions.find((item: { id: string }) => item.id === "cofactr-project-initial");
  const projectId = crypto.randomUUID();
  expect((await request.post(`${testBridge}/next/projects/create`, { headers, data: { projectId, name: `Cancel ${projectId}`, executionRoot: "/private/tmp", workflowVersionId: version.id, operationId: crypto.randomUUID() } })).ok()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId("wf-graph").click();
  await page.getByTestId("project-hub").press("e");
  const editor = page.getByTestId("graph-editor");
  await editor.getByLabel("Step kind").selectOption("agent");
  await editor.getByTestId("graph-add").click();
  await expect(editor.getByLabel("Selected step")).toHaveValue("agent-1");
  const target = editor.getByLabel("Target of done");
  await target.selectOption("planning");
  await expect(target).toHaveValue("planning");
  await target.selectOption("");
  await expect(target).toHaveValue("");
  await editor.getByTestId("graph-delete").click();
  await expect(editor.getByTestId("graph-delete")).toHaveText("Press again to delete step");
  await editor.getByTestId("graph-delete").click();
  await expect(editor.getByLabel("Selected step")).toHaveValue("");
  await editor.getByRole("button", { name: "Undo" }).click();
  await expect(editor.getByLabel("Selected step").locator('option[value="agent-1"]')).toHaveCount(1);
  await editor.press("Escape");
  await editor.getByRole("button", { name: "Discard changes" }).click();
  await expect(editor).toHaveCount(0);
  const project = await (await request.get(`${testBridge}/next/projects/${projectId}/workflow`, { headers })).json();
  expect(project.versionId).toBe(version.id);
  expect(project.effectiveDefinition.nodes["agent-1"]).toBeUndefined();
});

test("the library opens the editor for a version", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Workflows");
  await page.getByTestId("cmd-lib-store").click();
  const row = page.getByTestId("lib-row-cofactr-project");
  await row.getByRole("button", { name: "Edit version" }).first().click();
  const editor = page.getByTestId("graph-editor");
  await expect(editor.getByTestId("lane-canvas")).toHaveAttribute("data-layout-ready", "true");
  await editor.press("n");
  await expect(editor.getByLabel("Selected step")).toHaveValue("agent-1");
  await editor.press("Delete");
  await expect(editor.getByTestId("graph-delete")).toHaveText("Press again to delete step");
  await editor.press("Delete");
  await expect(editor.getByLabel("Selected step")).toHaveValue("");
  await editor.press("Escape");
  await expect(page.getByTestId("library-page")).toBeVisible();
});
