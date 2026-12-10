import { loadavg } from "node:os";
import { expect, test } from "@playwright/test";

test("sample startup", async ({ browser }) => {
  test.skip(process.env.MAST_NEXT_SAMPLE_STARTUP !== "1", "Set MAST_NEXT_SAMPLE_STARTUP=1 for diagnostic phase samples");
  test.setTimeout(120_000);
  for (let i = 0; i < 20; i++) {
    const load = loadavg()[0];
    const context = await browser.newContext();
    const page = await context.newPage();
    const started = performance.now();
    await page.goto("/", { waitUntil: "commit" });
    const visible = page.getByTestId("next-app").waitFor({ state: "visible" }).then(() => Math.round(performance.now() - started));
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
    console.log(JSON.stringify({ sample: i + 1, load, visible: await visible, ...marks }));
    await context.close();
  }
});

test("startup is visible within its budget", async ({ browser }) => {
  test.setTimeout(120_000);
  const samples: number[] = [];
  for (let i = 0; i < 10; i++) {
    const load = loadavg()[0];
    if (load > 10) console.log(`Startup budget skipped: one-minute load ${load.toFixed(2)} exceeds 10`);
    test.skip(load > 10, `Startup budget skipped: one-minute load ${load.toFixed(2)} exceeds 10`);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto("/", { waitUntil: "commit" });
      const elapsed = await page.evaluate(() => new Promise<number>((resolve) => {
        const check = () => {
          const app = document.querySelector('[data-testid="next-app"][data-shortcuts-ready="true"]');
          if (app && app.getBoundingClientRect().width > 0 && app.getBoundingClientRect().height > 0) {
            observer.disconnect();
            resolve(performance.now());
          }
        };
        const observer = new MutationObserver(check);
        observer.observe(document, { childList: true, subtree: true, attributes: true });
        check();
      }));
      samples.push(elapsed);
      console.log(`Startup sample ${i + 1}: ${elapsed.toFixed(0)} ms, load ${load.toFixed(2)}`);
    } finally {
      await context.close();
    }
  }
  samples.sort((a, b) => a - b);
  expect(samples[9]).toBeLessThan(900);
  expect((samples[4] + samples[5]) / 2).toBeLessThan(700);
});
