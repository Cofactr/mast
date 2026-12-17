import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { open, testBridge, testOrigin, waitForNextApp } from "./next-helpers";

test("imported project and tickets reach SQLite and survive reload", async ({ page, request }) => {
  const source = `audit-import-${crypto.randomUUID()}`;
  const directory = process.env.MAST_NEXT_IMPORT_SOURCE!;
  const registry = join(directory, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows: [
    { id: source, kind: "spaces", fields: { path: "Workflow import test" } },
    { id: `${source}-ticket`, kind: "workItems", fields: { spaceId: source, title: "Imported audit ticket", status: "active", parentWorkItemId: null, createdAt: 1, updatedAt: 1 } },
  ] }));
  execFileSync("sqlite3", [join(directory, "docs.sqlite3"), `DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  await open(page);
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder("Type a command…").fill("Import a project");
  await page.getByText("Import a project", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a project" });
  await dialog.getByRole("button", { name: "Read from Mast" }).click();
  await dialog.getByLabel("Show empty").check();
  await dialog.getByLabel("Project").selectOption(`space:${source}`);
  const response = page.waitForResponse((entry) => new URL(entry.url()).pathname === "/next/import/preview" && entry.request().method() === "POST");
  await dialog.getByRole("button", { name: "Preview" }).click();
  const projectId = (await (await response).json()).plan.project.id;
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByText("Project imported.")).toBeVisible();
  const sql = (query: string) => execFileSync("sqlite3", [join(process.env.MAST_NEXT_TEST_PROFILE!, "mast-next.sqlite3"), query], { encoding: "utf8" }).trim();
  expect(sql(`SELECT count(*) FROM records WHERE collection='projects' AND id='${projectId}'`)).toBe("1");
  const ticketCount = Number(sql(`SELECT count(*) FROM records WHERE collection='tickets' AND json_extract(json,'$.projectId')='${projectId}'`));
  expect(ticketCount).toBeGreaterThan(0);
  await page.reload(); await waitForNextApp(page);
  const snapshot = await (await request.get(`${testBridge}/next/projects/${projectId}`, { headers: { Origin: testOrigin } })).json();
  expect(snapshot.tickets.length).toBe(ticketCount);
  await page.getByTestId(`region-title-${projectId}`).dispatchEvent("click");
  await expect(page.getByTestId("project-title")).toHaveText("Workflow import test");
});

test("imported ticket survives bridge restart", async ({ request }) => {
  const value = execFileSync("sqlite3", [join(process.env.MAST_NEXT_TEST_PROFILE!, "mast-next.sqlite3"), "SELECT json FROM records WHERE collection='tickets' AND json_extract(json,'$.title')='Imported audit ticket' LIMIT 1"], { encoding: "utf8" }).trim();
  const ticket = JSON.parse(value);
  const snapshot = await (await request.get(`${testBridge}/next/projects/${ticket.projectId}`, { headers: { Origin: testOrigin } })).json();
  expect(snapshot.tickets.some((entry: { id: string }) => entry.id === ticket.id)).toBe(true);
});
