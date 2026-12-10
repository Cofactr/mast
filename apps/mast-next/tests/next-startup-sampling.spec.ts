import { loadavg } from "node:os";
import { test } from "@playwright/test";

test("sample startup", async ({ browser }) => {
  test.setTimeout(120_000);
  for (let i = 0; i < 20; i++) {
    const load = loadavg()[0];
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/", { waitUntil: "commit" });
    const marks = await page.evaluate(() => new Promise<Record<string, number>>((resolve) => {
      const check = () => {
        if (document.querySelector('[data-testid="next-app"][data-shortcuts-ready="true"]')) {
          observer.disconnect();
          requestAnimationFrame(() => resolve(Object.fromEntries(performance.getEntriesByType("mark").map((e) => [e.name, Math.round(e.startTime)]))));
        }
      };
      const observer = new MutationObserver(check);
      observer.observe(document, { childList: true, subtree: true, attributes: true });
      check();
    }));
    console.log(JSON.stringify({ sample: i + 1, load, ...marks }));
    await context.close();
  }
});
