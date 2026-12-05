import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { open, setReadOnly } from "./next-helpers";

const bridge = "http://127.0.0.1:5195";
const headers = { Origin: "http://127.0.0.1:5196" };

test("imported project can attach the preset and start a run", async ({ page, request }) => {
  const directory = process.env.MAST_NEXT_IMPORT_SOURCE;
  if (!directory || !directory.startsWith("/")) throw new Error("An isolated import fixture is required");
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "../../crates/next-core/tests/fixtures/real/fixture.json"), "utf8"));
  const original = fixture.projects[0];
  const sourceId = `workflow-import-${Date.now()}`;
  const rows = [{ id: sourceId, kind: "spaces", fields: { path: "Workflow import test" } }, ...fixture.tickets.filter((ticket: { projectId: string }) => ticket.projectId === original.id).slice(0, 2).map((ticket: { id: string; title: string }) => {
    const shape = fixture.ticketShape.find((item: { ticketId: string }) => item.ticketId === ticket.id);
    return { id: ticket.id, kind: "workItems", fields: { spaceId: sourceId, title: ticket.title, status: shape.status, createdAt: shape.createdOffsetMs, updatedAt: shape.updatedOffsetMs } };
  })];
  const registry = join(directory, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows }));
  execFileSync("sqlite3", [join(directory, "docs.sqlite3"), `CREATE TABLE snapshots (doc_id TEXT, bytes BLOB); INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  const library = await (await request.get(`${bridge}/next/workflows`, { headers })).json();
  expect(library.workflows.some((workflow: { name: string }) => workflow.name === "Cofactr project")).toBeTruthy();
  await open(page);
  await setReadOnly(page, false);
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder("Type a command…").fill("Import a project");
  await page.getByText("Import a project", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a project" });
  await dialog.getByRole("button", { name: "Read from Mast" }).click();
  await dialog.getByLabel("Project").selectOption(`space:${sourceId}`);
  await dialog.getByRole("button", { name: "Preview" }).click();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByText("Project imported.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  const global = await (await request.get(`${bridge}/next/global`, { headers })).json();
  const project = global.map.projects.find((entry: { project: { name: string } }) => entry.project.name === "Workflow import test").project;
  expect(await (await request.get(`${bridge}/next/projects/${project.id}/workflow`, { headers })).json()).toBeNull();
  await page.getByTestId(`region-title-${project.id}`).dispatchEvent("click");
  await page.getByTestId(`actions-btn-${project.id}`).click();
  await page.getByTestId("act-start-chat").click();
  const start = page.getByTestId("start-chat");
  await expect(start.getByText("Attach a workflow to this project before starting a run.")).toBeVisible();
  await start.getByRole("button", { name: "Use workflow" }).click();
  await start.getByLabel("Workflow").selectOption({ label: "Cofactr project" });
  await start.getByRole("button", { name: "Preview" }).click();
  await start.getByRole("button", { name: "Use workflow" }).last().click();
  await expect(start.getByText("Attach a workflow to this project before starting a run.")).toHaveCount(0);
  const selected = await (await request.get(`${bridge}/next/projects/${project.id}/workflow`, { headers })).json();
  expect(selected.workflowId).toBe("cofactr-project");
  const snapshot = await (await request.get(`${bridge}/next/projects/${project.id}`, { headers })).json();
  expect(snapshot.board.columns.length).toBeGreaterThan(0);
  await start.getByTestId("start-prompt").fill("Start the project");
  await start.getByTestId("start-submit").click();
  await expect(start).toHaveCount(0);
  const after = await (await request.get(`${bridge}/next/projects/${project.id}`, { headers })).json();
  expect(after.runs.some((run: { workflowVersionId: string }) => run.workflowVersionId === selected.effectiveVersionId)).toBeTruthy();
});

test("invalid definitions are refused by inspection", async ({ request }) => {
  const response = await request.post(`${bridge}/next/workflows/inspect`, { headers, data: { text: "{" } });
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  expect(result.definition).toBeNull();
  expect(result.problems.length).toBeGreaterThan(0);
});
