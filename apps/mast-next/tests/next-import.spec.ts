import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { open } from "./next-helpers";

test("groups candidates by Space, sorts by open tickets and hides empty candidates", async ({ page }) => {
  const directory = process.env.MAST_NEXT_IMPORT_SOURCE;
  if (!directory || !directory.startsWith("/tmp/")) throw new Error("An isolated import fixture is required.");
  const item = (id: string, spaceId: string, parentWorkItemId: string | null = null) => ({ id, kind: "workItems", fields: { spaceId, title: id, status: "active", parentWorkItemId, createdAt: 1, updatedAt: 1 } });
  const rows = [
    { id: "space-a", kind: "spaces", fields: { path: "Alpha" } },
    { id: "space-b", kind: "spaces", fields: { path: "Beta" } },
    item("parent-a", "space-a"), item("parent-b", "space-a"),
    item("leaf-a", "space-a", "parent-a"), item("leaf-b", "space-a", "parent-a"),
    item("leaf-c", "space-a", "parent-b"), item("leaf-d", "space-b"),
  ];
  const registry = join(directory, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows }));
  execFileSync("sqlite3", [join(directory, "docs.sqlite3"), `CREATE TABLE IF NOT EXISTS snapshots (doc_id TEXT, bytes BLOB); DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  await open(page);
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder("Type a command…").fill("Import a project");
  await page.getByText("Import a project", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a project" });
  await dialog.getByRole("button", { name: "Read from Mast" }).click();
  const select = dialog.getByLabel("Project");
  await expect.poll(() => select.locator("optgroup").evaluateAll((groups) => groups.map((group) => group.getAttribute("label")))).toEqual(["Alpha", "Beta"]);
  await expect.poll(() => select.locator('optgroup[label="Alpha"] option').evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))).toEqual(["space:space-a", "workItem:parent-a", "workItem:parent-b"]);
  await expect(select.locator('option[value="workItem:leaf-a"]')).toHaveCount(0);
  await dialog.getByLabel("Show empty").check();
  await select.selectOption("workItem:leaf-a");
  await dialog.getByLabel("Show empty").uncheck();
  await expect(select).toHaveValue("");
  await expect(select.locator('option[value="workItem:leaf-a"]')).toHaveCount(0);
});

test("previews a project before importing and can undo it", async ({ page }) => {
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "../../crates/next-core/tests/fixtures/real/fixture.json"), "utf8"));
  const original = fixture.projects.find((candidate: { id: string }) => fixture.tickets.some((ticket: { projectId: string; status: string }) => ticket.projectId === candidate.id && ticket.status !== "done"));
  const project = { ...original, id: `${original.id}-${Date.now()}` };
  const rows = [{ id: project.id, kind: "spaces", fields: { path: project.name } }, ...fixture.tickets.filter((ticket: { projectId: string }) => ticket.projectId === original.id).map((ticket: { id: string; title: string }) => {
    const shape = fixture.ticketShape.find((item: { ticketId: string }) => item.ticketId === ticket.id);
    return { id: ticket.id, kind: "workItems", fields: { spaceId: project.id, title: ticket.title, status: shape.status, parentWorkItemId: shape.parentTicketId, createdAt: shape.createdOffsetMs, updatedAt: shape.updatedOffsetMs } };
  })];
  const directory = process.env.MAST_NEXT_IMPORT_SOURCE;
  if (!directory || !directory.startsWith("/tmp/")) throw new Error("Set MAST_NEXT_IMPORT_SOURCE to an isolated /tmp fixture directory.");
  mkdirSync(directory, { recursive: true });
  const registry = join(directory, "registry.json");
  const backup = join(directory, "docs.sqlite3");
  writeFileSync(registry, JSON.stringify({ v: 1, rows }));
  execFileSync("sqlite3", [backup, `CREATE TABLE IF NOT EXISTS snapshots (doc_id TEXT, bytes BLOB); DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  await open(page);
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder("Type a command…").fill("Import a project");
  await page.getByText("Import a project", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a project" });
  await dialog.getByRole("button", { name: "Read from Mast" }).click();
  await dialog.getByLabel("Project").selectOption(`space:${project.id}`);
  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
  await expect(dialog.getByText("Chat history remains in Mast.app.")).toBeVisible();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByText("Project imported.")).toBeVisible();
  await dialog.getByRole("button", { name: "Undo import" }).click();
  await dialog.getByRole("button", { name: "Confirm undo" }).click();
  await expect(dialog.getByText("Import undone.")).toBeVisible();
});

test("large import preview keeps its actions visible", async ({ page }) => {
  const directory = process.env.MAST_NEXT_IMPORT_SOURCE!;
  const rows = [
    { id: "large-space", kind: "spaces", fields: { path: "Large project" } },
    ...Array.from({ length: 220 }, (_, i) => ({ id: `large-${i}`, kind: "workItems", fields: { spaceId: "large-space", title: `Item ${i}`, status: "active", parentWorkItemId: null, createdAt: 1, updatedAt: 1 } })),
  ];
  const registry = join(directory, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows }));
  execFileSync("sqlite3", [join(directory, "docs.sqlite3"), `DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page);
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder("Type a command…").fill("Import a project");
  await page.getByText("Import a project", { exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a project" });
  await dialog.getByRole("button", { name: "Read from Mast" }).click();
  await dialog.getByLabel("Project").selectOption("space:large-space");
  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(220);
  for (const size of [{ width: 1100, height: 700 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    for (const name of ["Import", "Close"]) {
      const box = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      expect(box && box.y + box.height).toBeLessThanOrEqual(size.height);
    }
  }
});
