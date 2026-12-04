import { defineConfig } from "@playwright/test";

/**
 * The walkthrough: the mock bridge and the synthetic world, with stand-in data only. These specs test the prototype's scripted story, not
 * Mast Next's own store, and never count as T5 acceptance. The Next specs (playwright.next.config.ts) run on the real store.
 */
export default defineConfig({
  testDir: "./tests",
  testIgnore: "next-*.spec.ts",
  use: { baseURL: "http://127.0.0.1:5180", viewport: { width: 1725, height: 890 }, headless: true },
  webServer: { command: "VITE_MAST_API=mock npm run dev", url: "http://127.0.0.1:5180", reuseExistingServer: false, timeout: 30000 },
});
