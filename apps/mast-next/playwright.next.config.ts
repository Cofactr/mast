import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "next-*.spec.ts",
  use: { baseURL: "http://127.0.0.1:5180", headless: true },
  webServer: [
    { command: "npm run bridge:fixture", url: "http://127.0.0.1:5181/next/global", reuseExistingServer: false, timeout: 180_000 },
    { command: "npm run dev", url: "http://127.0.0.1:5180", reuseExistingServer: false, timeout: 180_000 },
  ],
});
