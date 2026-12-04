import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "next-*.spec.ts",
  use: { baseURL: "http://127.0.0.1:5180", headless: true },
  webServer: [
    { command: "MAST_NEXT_BRIDGE_PORT=5185 MAST_NEXT_FIXTURE_SCENARIO=cofactr npm run bridge:fixture", url: "http://127.0.0.1:5185/next/global", reuseExistingServer: false, timeout: 180_000 },
    { command: "VITE_MAST_NEXT_BRIDGE=http://127.0.0.1:5185 npm run dev", url: "http://127.0.0.1:5180", reuseExistingServer: false, timeout: 180_000 },
  ],
});
