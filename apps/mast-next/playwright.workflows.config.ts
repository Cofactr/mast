import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "next-workflows.spec.ts",
  use: { baseURL: "http://127.0.0.1:5196", headless: true },
  webServer: [
    { command: "MAST_NEXT_BRIDGE_PORT=5195 MAST_NEXT_RUNTIME_PORT=27662 MAST_NEXT_FIXTURE_SCENARIO=cofactr npm run bridge:fixture", url: "http://127.0.0.1:5195/next/global", reuseExistingServer: false, timeout: 180_000 },
    { command: "VITE_MAST_NEXT_BRIDGE=http://127.0.0.1:5195 ./node_modules/.bin/vite --host 127.0.0.1 --port 5196 --strictPort", url: "http://127.0.0.1:5196", reuseExistingServer: false, timeout: 180_000 },
  ],
});
