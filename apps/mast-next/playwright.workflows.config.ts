import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const importSource = process.env.MAST_NEXT_IMPORT_SOURCE ?? join(tmpdir(), "mast-next-workflow-import-5195");
mkdirSync(importSource, { recursive: true });
process.env.MAST_NEXT_IMPORT_SOURCE = importSource;

export default defineConfig({
  testDir: "./tests",
  testMatch: "next-workflows.spec.ts",
  use: { baseURL: "http://127.0.0.1:5196", headless: true },
  webServer: [
    { command: "MAST_NEXT_BRIDGE_PORT=5195 MAST_NEXT_RUNTIME_PORT=27662 MAST_NEXT_FIXTURE_SCENARIO=workflow npm run bridge:fixture", url: "http://127.0.0.1:5195/next/global", reuseExistingServer: false, timeout: 180_000, env: { MAST_NEXT_IMPORT_SOURCE: importSource } },
    { command: "VITE_MAST_NEXT_BRIDGE=http://127.0.0.1:5195 ./node_modules/.bin/vite --host 127.0.0.1 --port 5196 --strictPort", url: "http://127.0.0.1:5196", reuseExistingServer: false, timeout: 180_000 },
  ],
});
