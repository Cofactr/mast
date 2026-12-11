// Fixture ports (bridge/runtime): UI 5185/27656; search 5186/27658;
// import 5187/27659; runner 5188/27660; T1b 5189/27661; bridge 5191/27657.
import { defineConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

const bridge = new URL(process.env.MAST_NEXT_TEST_BRIDGE ?? "http://127.0.0.1:5185");
const vite = new URL(process.env.MAST_NEXT_TEST_VITE ?? "http://127.0.0.1:5180");
if ([bridge, vite].some((url) => url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || Number(url.port) === 0 || url.pathname !== "/" || url.search || url.hash || url.username || url.password)) throw new Error("Fixture URLs must be loopback HTTP origins with explicit ports.");
process.env.MAST_NEXT_TEST_BRIDGE = bridge.origin;
process.env.MAST_NEXT_TEST_VITE = vite.origin;
process.env.VITE_MAST_NEXT_BRIDGE = bridge.origin;
// Scripted mock replies are isolated to this bridge. They start with the plan-ticket fixtures;
// specs that add their own replies prepend them and restore this base afterwards.
const responses = JSON.parse(readFileSync(resolve("tests/fixtures/plan-ticket-responses.json"), "utf8"));
responses.push({ promptContains: "plan-ticket-budget-fixture", response: { outcome: "plan_ready", tickets: Array.from({ length: 50 }, (_, index) => ({ key: `t${index}`, title: `Ticket ${index}`, description: "Stand-in work", dependsOn: [] })) } });
if (!process.env.MAST_NEXT_MOCK_SCRIPT?.startsWith("/tmp/mast-next-mock-script-")) {
  process.env.MAST_NEXT_MOCK_SCRIPT = join(mkdtempSync("/tmp/mast-next-mock-script-"), "responses.json");
  writeFileSync(process.env.MAST_NEXT_MOCK_SCRIPT, JSON.stringify(responses));
}
const mockScript = process.env.MAST_NEXT_MOCK_SCRIPT;


// Dedicated directory tree for folder completion; contains no user data.
const folderHome = mkdtempSync("/tmp/mast-next-folders-");
for (const folder of ["Projects/mast-app/.git", "Projects/cofactr/ui/.git", "Projects/.hidden", "Projects/mast-app/nested", "Projects/node_modules/ignored/.git", "Projects/Mast.app/MastNested/.git", "Projects/Mast.bundle", "Projects/Mast.framework"]) mkdirSync(join(folderHome, folder), { recursive: true });
symlinkSync(folderHome, join(folderHome, "Projects/mast-app/loop"));
process.env.MAST_NEXT_FOLDER_HOME = folderHome;


export default defineConfig({
  testDir: "./tests",
  testMatch: "next-*.spec.ts",
  outputDir: process.env.MAST_NEXT_TEST_OUTPUT_DIR ?? "test-results",
  retries: 0,
  // Import and workflow specs replace the same fixture source.
  workers: 1,
  use: { baseURL: vite.origin, headless: true },
  webServer: [
    { command: "npm run bridge:fixture", env: { MAST_NEXT_BRIDGE_PORT: bridge.port, MAST_NEXT_FIXTURE_SCENARIO: process.env.MAST_NEXT_TEST_PROFILE ? "workflow" : "cofactr", MAST_NEXT_FIXTURE_DELETED_PROJECTS: "500", MAST_NEXT_MOCK_SCRIPT: process.env.MAST_NEXT_MOCK_SCRIPT ?? mockScript }, url: `${bridge.origin}/next/global`, reuseExistingServer: false, timeout: 180_000 },
    { command: `./node_modules/.bin/vite --host 127.0.0.1 --port ${vite.port} --strictPort`, env: { VITE_MAST_NEXT_BRIDGE: bridge.origin }, url: vite.origin, reuseExistingServer: false, timeout: 180_000 },
  ],
});
