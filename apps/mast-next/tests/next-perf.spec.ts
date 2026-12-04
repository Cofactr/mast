import { expect, test } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/** Real scale: the fixture has 944 tickets and 1,477 asks. The first screen and the main interactions stay quick. */
test("real-scale interactions are fast", async ({ page }) => {
  const t0 = Date.now();
  await open(page);
  const firstMs = Date.now() - t0;
  expect(fixture.tickets.length).toBeGreaterThan(900);
  expect(firstMs).toBeLessThan(5000);
  const timed = async (testid: string) => {
    const t = await page.evaluate(
      (id) =>
        new Promise<number>((resolve) => {
          const s = performance.now();
          (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - s)));
        }),
      testid,
    );
    return t;
  };
  const inbox = await timed("tab-inbox");
  const map = await timed("tab-map");
  console.log(`first screen ${firstMs} ms, inbox tab ${Math.round(inbox)} ms, map tab ${Math.round(map)} ms`);
  expect(inbox).toBeLessThan(500);
  expect(map).toBeLessThan(500);
});
