// Fixture ports (bridge/runtime): UI 5185/27656; search 5186/27658;
// import 5187/27659; runner 5188/27660; T1b 5189/27661; bridge 5191/27657.
import { defineConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The tests replace this invented registry with their own scrubbed fixture rows.
// Keep the same source in Playwright workers and the bridge; never use a Mast profile.
let importSource = process.env.MAST_NEXT_TEST_IMPORT_SOURCE;
if (!importSource?.startsWith("/tmp/mast-next-import-")) {
  importSource = mkdtempSync("/tmp/mast-next-import-");
  const registry = join(importSource, "registry.json");
  writeFileSync(registry, JSON.stringify({ v: 1, rows: [] }));
  execFileSync("sqlite3", [join(importSource, "docs.sqlite3"), `CREATE TABLE snapshots (doc_id TEXT, bytes BLOB); INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
  process.env.MAST_NEXT_TEST_IMPORT_SOURCE = importSource;
}
process.env.MAST_NEXT_IMPORT_SOURCE = importSource;

// Dedicated directory tree for folder completion; contains no user data.
const folderHome = mkdtempSync("/tmp/mast-next-folders-");
for (const folder of ["Projects/mast-app/.git", "Projects/cofactr/ui/.git", "Projects/.hidden", "Projects/mast-app/nested", "Projects/node_modules/ignored/.git", "Projects/Mast.app/MastNested/.git", "Projects/Mast.bundle", "Projects/Mast.framework"]) mkdirSync(join(folderHome, folder), { recursive: true });
symlinkSync(folderHome, join(folderHome, "Projects/mast-app/loop"));
process.env.MAST_NEXT_FOLDER_HOME = folderHome;


export default defineConfig({
  testDir: "./tests",
  testMatch: "next-*.spec.ts",
  // Import and workflow specs replace the same fixture source.
  workers: 1,
  use: { baseURL: "http://127.0.0.1:5180", headless: true },
  webServer: [
    { command: "MAST_NEXT_BRIDGE_PORT=5185 MAST_NEXT_FIXTURE_SCENARIO=cofactr npm run bridge:fixture", url: "http://127.0.0.1:5185/next/global", reuseExistingServer: false, timeout: 180_000 },
    { command: "VITE_MAST_NEXT_BRIDGE=http://127.0.0.1:5185 npm run dev", url: "http://127.0.0.1:5180", reuseExistingServer: false, timeout: 180_000 },
  ],
});
