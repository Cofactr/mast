import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: 'engine-adapter.spec.ts',
  use: { baseURL: 'http://127.0.0.1:5183', headless: true },
  webServer: { command: 'npm run dev -- --port 5183 --strictPort', url: 'http://127.0.0.1:5183', reuseExistingServer: false, timeout: 30000 },
});
