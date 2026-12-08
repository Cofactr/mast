import { expect, test } from "@playwright/test";
import { busiest, open, scenario } from "./next-helpers";

/** Chats on the Cofactr scenario: vitals and ⌘K read them from the store. */
test.describe("chats and vitals", () => {
  test("no chat is working, so the top bar says 0 agents working and the popover is empty", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("v-working")).toHaveText("0");
    await page.getByTestId("vital-agents").click();
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    w.clean();
  });
  test("the vitals bar shows disk and CPU from the bridge", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("v-disk")).toContainText("GB");
    await expect(page.getByTestId("vitals")).toContainText("cpu");
  });
  test("⌘K lists the store's chats by name and opens one in a tab", async ({ page, request }) => {
    const sc = await scenario(request);
    expect(sc.chats.length).toBeGreaterThan(0);
    const w = await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const chat = sc.chats.find((c) => c.role === "reviewer")!;
    expect(chat).toBeDefined();
    await page.getByTestId("palette-input").fill(chat.name);
    await expect(page.getByTestId(`cmd-chat-${chat.id}`)).toBeVisible();
    await page.getByTestId(`cmd-chat-${chat.id}`).click();
    await expect(page.getByTestId(`tab-chat:${chat.id}`)).toBeVisible();
    await expect(page.getByTestId("pane-chat")).toBeVisible();
    w.clean();
  });
  test("chats that wait on a person are listed under Waiting", async ({ page, request }) => {
    const sc = await scenario(request);
    const waiting = sc.chats.filter((c) => c.state === "needs" || c.waitingOnAskId);
    expect(waiting.length).toBeGreaterThan(0);
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("group-Waiting")).toBeVisible();
    for (const c of waiting) await expect(page.getByTestId(`cmd-chat-${c.id}`)).toBeVisible();
  });
  test("a chat of the busiest project is named by its project in ⌘K", async ({ page, request }) => {
    const sc = await scenario(request);
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const c = sc.chats[0];
    await page.getByTestId("palette-input").fill(c.name);
    await expect(page.getByTestId(`cmd-chat-${c.id}`)).toContainText(busiest.name.slice(0, 10));
  });
});
