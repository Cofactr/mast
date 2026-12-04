import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  use: { baseURL: "http://127.0.0.1:5184", viewport: { width: 1725, height: 890 }, headless: true },
  webServer: { command: "npx vite --config vite.review.config.ts --host 127.0.0.1 --port 5184 --strictPort", url: "http://127.0.0.1:5184", reuseExistingServer: false, timeout: 30000 },
});
