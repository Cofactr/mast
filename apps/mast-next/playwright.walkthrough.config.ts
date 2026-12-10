import { defineConfig } from "@playwright/test";

/**
 * The walkthrough: the mock bridge and the synthetic world, with stand-in data only. These specs test the prototype's scripted story, not
 * Mast Next's own store, and never count as T5 acceptance. The Next specs (playwright.next.config.ts) run on the real store.
 */
const vite = new URL(process.env.MAST_NEXT_TEST_VITE ?? "http://127.0.0.1:5180");
if (vite.protocol !== "http:" || vite.hostname !== "127.0.0.1" || !vite.port || vite.pathname !== "/" || vite.search || vite.hash) throw new Error("Walkthrough URL must be a loopback origin with an explicit port.");

export default defineConfig({
  testDir: "./tests",
  testIgnore: "next-*.spec.ts",
  use: { baseURL: vite.origin, viewport: { width: 1725, height: 890 }, headless: true },
  webServer: { command: `VITE_MAST_API=mock npm run dev -- --host 127.0.0.1 --port ${vite.port} --strictPort`, url: vite.origin, reuseExistingServer: false, timeout: 30000 },
});
