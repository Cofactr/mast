import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Prepare only the scrubbed Mast import source, not the Next workflow library. */
export function prepareImportFixture(directory: string, sourceId: string) {
  if (!directory.startsWith("/tmp/mast-next-import-")) throw new Error("An isolated import fixture is required");
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "../../crates/next-core/tests/fixtures/real/fixture.json"), "utf8"));
  const original = fixture.projects[0];
  const rows = [{ id: sourceId, kind: "spaces", fields: { path: "Workflow import test" } }, ...fixture.tickets.filter((ticket: { projectId: string }) => ticket.projectId === original.id).slice(0, 2).map((ticket: { id: string; title: string }) => {
    const shape = fixture.ticketShape.find((item: { ticketId: string }) => item.ticketId === ticket.id);
    return { id: ticket.id, kind: "workItems", fields: { spaceId: sourceId, title: ticket.title, status: shape.status, createdAt: shape.createdOffsetMs, updatedAt: shape.updatedOffsetMs } };
  })];
  const registry = join(directory, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows }));
  execFileSync("sqlite3", [join(directory, "docs.sqlite3"), `CREATE TABLE IF NOT EXISTS snapshots (doc_id TEXT, bytes BLOB); DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
}
