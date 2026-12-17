import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { busiest, open, openAsks, testBridge, testOrigin, waitForNextApp } from "./next-helpers";

const headers = { Origin: testOrigin };
const sql = (query: string) => execFileSync("sqlite3", [join(process.env.MAST_NEXT_TEST_PROFILE!, "mast-next.sqlite3"), query], { encoding: "utf8" }).trim();

test("Inbox answer is stored and survives reload", async ({ page, request }) => {
  const global = await (await request.get(`${testBridge}/next/global`, { headers })).json();
  const ids = new Set(global.inbox.groups.flatMap((group: { asks: { id: string }[] }) => group.asks.map((ask) => ask.id)));
  const ask = openAsks.find((entry) => ids.has(entry.id) && entry.projectId !== busiest.id && !entry.destructive && entry.options.length && !entry.options.some((option) => option.danger))!;
  expect(ask).toBeTruthy();
  await open(page);
  await page.getByTestId("tab-inbox").click();
  const toggle = page.getByTestId(`ix-group-toggle-${ask.projectId}`);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const card = page.getByTestId("pane-inbox").locator(`[data-id="${ask.id}"]`);
  await card.getByTestId(`option-${ask.id}-${ask.options[0].key}`).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => sql(`SELECT json_extract(json,'$.resolution.key') FROM records WHERE collection='asks' AND id='${ask.id}'`)).toBe(ask.options[0].key);
  await page.reload(); await waitForNextApp(page);
  const snapshot = await (await request.get(`${testBridge}/next/projects/${ask.projectId}`, { headers })).json();
  expect(snapshot.asks.find((entry: { id: string }) => entry.id === ask.id).resolution.key).toBe(ask.options[0].key);
});

test("chat rename, archive and delete reach SQLite", async ({ page, request }) => {
  const snapshot = await (await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers })).json();
  const chat = snapshot.chats.find((entry: { state: string; role: string }) => entry.state === "idle");
  expect(chat).toBeTruthy();
  const name = `Audit chat ${crypto.randomUUID()}`;
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  const actions = page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / });
  await actions.click(); await page.getByTestId("act-rename-chat").click();
  await page.getByTestId("act-input").fill(name); await page.getByTestId("act-submit").click();
  await expect.poll(() => sql(`SELECT json_extract(json,'$.name') FROM records WHERE collection='chats' AND id='${chat.id}'`)).toBe(name);
  await page.reload(); await waitForNextApp(page);
  await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
  await actions.click(); await page.getByTestId("act-archive").click(); await page.getByTestId("act-archive").click();
  await expect.poll(() => sql(`SELECT json_extract(json,'$.archived') FROM records WHERE collection='chats' AND id='${chat.id}'`)).toBe("1");
  await page.reload(); await waitForNextApp(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(name);
  await page.getByTestId(`cmd-restore-archived-chat:${chat.id}`).click();
  await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
  await actions.click(); await page.getByTestId("act-delete-chat").click(); await page.getByTestId("act-delete-chat").click();
  await expect.poll(() => sql(`SELECT count(*) FROM records WHERE collection='deleted_chats' AND id='${chat.id}'`)).toBe("1");
  await page.reload(); await waitForNextApp(page);
  expect(sql(`SELECT count(*) FROM records WHERE collection='chats' AND id='${chat.id}'`)).toBe("0");
});

test("saved review comment remains window-local and does not reach SQLite", async ({ page, browser, request }) => {
  const snapshot = await (await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers })).json();
  const ask = snapshot.asks.find((entry: { title: string; resolution: unknown }) => entry.title.startsWith("Ready for review") && !entry.resolution);
  expect(ask).toBeTruthy();
  const marker = `Audit review ${crypto.randomUUID()}`;
  const openReview = async (target: typeof page) => {
    await open(target);
    await target.getByTestId("tab-inbox").click();
    const toggle = target.getByTestId(`ix-group-toggle-${busiest.id}`);
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    await target.getByTestId(`evidence-${ask.id}`).dispatchEvent("click");
    await expect(target.getByTestId("review-line-1")).toBeVisible();
  };
  await openReview(page);
  await page.getByTestId("review-line-1").click();
  await page.getByLabel("Comment", { exact: true }).fill(marker);
  await page.getByTestId("review-save").click();
  await expect(page.getByTestId("evidence-pane")).toContainText(marker);
  await expect(page.getByTestId("evidence-pane")).toContainText("Drafts stay in this window");
  expect(sql(`SELECT count(*) FROM records WHERE instr(json, '${marker}') > 0`)).toBe("0");
  await page.reload(); await waitForNextApp(page);
  await openReview(page);
  await expect(page.getByTestId("evidence-pane")).toContainText(marker);
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    await openReview(other);
    await expect(other.getByTestId("evidence-pane")).not.toContainText(marker);
  } finally { await context.close(); }
});

test("Inbox answer and deleted chat survive bridge restart", async ({ request }) => {
  const answered = openAsks.find((item) => item.projectId !== busiest.id && !item.destructive && item.options.length > 0 && !item.options.some((option) => option.danger) && sql(`SELECT coalesce(json_extract(json,'$.resolution.key'),'') FROM records WHERE collection='asks' AND id='${item.id}'`));
  expect(answered).toBeTruthy();
  const ask = JSON.parse(sql(`SELECT json FROM records WHERE collection='asks' AND id='${answered!.id}'`));
  const snapshot = await (await request.get(`${testBridge}/next/projects/${ask.projectId}`, { headers })).json();
  expect(snapshot.asks.find((entry: { id: string }) => entry.id === ask.id)?.resolution.key).toBe(ask.resolution.key);
  const deletedId = sql("SELECT id FROM records WHERE collection='deleted_chats' AND json_extract(json,'$.name') LIKE 'Audit chat %' LIMIT 1");
  expect(deletedId).toBeTruthy();
  const global = await (await request.get(`${testBridge}/next/global`, { headers })).json();
  expect(global.chats.some((entry: { id: string }) => entry.id === deletedId)).toBe(false);
});
