import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";

/** Run an action inside the page and resolve with the milliseconds until the next painted frame. */
const timed = (page: Page, action: string) =>
  page.evaluate(
    (src) =>
      new Promise<number>((resolve) => {
        const t0 = performance.now();
        // eslint-disable-next-line no-new-func
        new Function(src)();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)));
      }),
    action,
  );
const key = (k: string, mods = "") =>
  `(document.activeElement && document.activeElement !== document.body ? document.activeElement : document.querySelector('[data-testid=next-app]')).dispatchEvent(new KeyboardEvent('keydown', {key: '${k}', bubbles: true, ${mods}}))`;
const click = (testid: string) => `document.querySelector('[data-testid="${testid}"]').click()`;
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, p50: s[Math.floor(s.length / 2)], max: s[s.length - 1] };
};

test("real-scale interactions are fast", async ({ page }) => {
  test.setTimeout(120_000);
  const result: Record<string, unknown> = {};
  const start = Date.now();
  const rate = Number(process.env.PERF_THROTTLE ?? 1);
  if (rate > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
  await page.goto(`${process.env.PERF_BASE ?? ""}/?bare=1&scale=1`);
  await expect(page.getByTestId("next-app")).toBeVisible();
  result.firstRenderMs = await page.evaluate(() => performance.now());
  result.wallMs = Date.now() - start;
  await page.waitForTimeout(300);
  result.inboxTab = await timed(page, click("tab-inbox"));
  await page.waitForTimeout(200);
  // open some tabs and switch between them
  await page.getByTestId("tab-map").click();
  const switches: number[] = [];
  for (const t of ["tab-inbox", "tab-map", "tab-inbox", "tab-map"]) {
    switches.push(await timed(page, click(t)));
    await page.waitForTimeout(100);
  }
  result.switchTabs = stats(switches);
  // ⌘K
  result.paletteOpen = await timed(page, key("k", "ctrlKey: true"));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  // the Inbox tab with every group open: the heaviest list
  await page.getByTestId("tab-inbox").click();
  await page.waitForTimeout(200);
  const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
  result.openAllGroups = await timed(
    page,
    `document.querySelectorAll('[data-testid=pane-inbox] [data-testid^="ix-group-toggle-"][aria-expanded=false]').forEach((b) => b.click())`,
  );
  expect(await closed.count()).toBe(0);
  result.cardsInDom = await page.getByTestId("pane-inbox").locator("[data-testid=inbox-item]").count();
  await page.getByTestId("inbox-tab").focus();
  const js: number[] = [];
  for (let i = 0; i < 30; i++) js.push(await timed(page, key("j")));
  result.jkThirty = stats(js);
  // a snapshot update re-derives the model
  await page.evaluate(() => (window as unknown as { __mockTouch: () => void }).__mockTouch());
  await page.waitForTimeout(400);
  result.hydrateMs = stats(await page.evaluate(() => (window as unknown as { __mnStream: { hydrateMs: number[] } }).__mnStream.hydrateMs));
  // the Map and ⌘K with 293 chats
  result.mapOpen = await timed(page, click("tab-map"));
  await page.waitForTimeout(100);
  // a chat with a 300-message transcript
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Chat 12 ");
  const open = page.waitForSelector("[data-testid^=chat-][data-chat]", { timeout: 20000 });
  const t0 = Date.now();
  await page.keyboard.press("Enter");
  await open;
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="msg-agent"]').length > 0);
  result.openLongChatWallMs = Date.now() - t0;
  result.transcriptDomNodes = await page.evaluate(() => document.querySelectorAll("*").length);
  result.domNodesInboxTab = await (async () => {
    await page.getByTestId("tab-inbox").click();
    return page.evaluate(() => document.querySelectorAll("*").length);
  })();
  console.log("PERF", JSON.stringify(result));
  writeFileSync(process.env.PERF_OUT ?? "/tmp/mast-next-real/perf.json", JSON.stringify(result, null, 1));
  if (!process.env.PERF_NO_ASSERT) {
    expect(result.firstRenderMs as number).toBeLessThan(500);
    expect(result.inboxTab as number).toBeLessThan(100);
    expect((result.switchTabs as { max: number }).max).toBeLessThan(100);
    expect(result.paletteOpen as number).toBeLessThan(100);
    expect((result.jkThirty as { max: number }).max).toBeLessThan(100);
    expect(result.openAllGroups as number).toBeLessThan(100);
    expect((result.hydrateMs as { max: number }).max).toBeLessThan(100);
    expect(result.mapOpen as number).toBeLessThan(100);
    expect(result.openLongChatWallMs as number).toBeLessThan(500);
  }
});
