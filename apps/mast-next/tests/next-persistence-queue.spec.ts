import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open, scenario, waitForNextApp } from "./next-helpers";

test("edited queued message survives reload and reaches the mock chat", async ({ page, request }) => {
  test.setTimeout(90000);
  const phase = process.env.MAST_NEXT_QUEUE_RESTART_PHASE;
  const profile = process.env.MAST_NEXT_TEST_PROFILE;
  if (phase && !profile) throw new Error("Queue restart requires a scratch profile");
  const previous = phase === "read" ? JSON.parse(readFileSync(join(profile!, "queue-audit.json"), "utf8")) : null;
  const chat = previous ? { id: previous.chatId, name: previous.chatName } : (await scenario(request)).chats.find((entry) => entry.role === "reviewer")!;
  const marker = previous?.marker ?? `Audit queued message ${crypto.randomUUID()}`;
  const script = process.env.MAST_NEXT_MOCK_SCRIPT!, original = readFileSync(script, "utf8");
  writeFileSync(script, JSON.stringify([{ promptContains: marker, response: "Received: {{prompt}}" }, ...JSON.parse(original)]));
  try {
    await open(page); await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(chat.name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
    if (phase === "read") {
      const row = page.locator('li[data-testid^="queued-"]').filter({ hasText: marker });
      await expect(row).toBeVisible();
      const send = row.getByRole("button", { name: "Send now" });
      await send.click();
      const confirm = row.getByRole("button", { name: "Press again to stop the turn and send" });
      await expect.poll(async () => (await confirm.isVisible().catch(() => false)) || !(await row.isVisible().catch(() => false))).toBe(true);
      if (await confirm.isVisible()) await confirm.click();
      await expect(page.getByTestId("msg-agent").last()).toContainText(marker, { timeout: 45000 });
      return;
    }
    const composer = page.getByTestId("composer-input");
    await composer.fill("[mock:slow] Audit preceding turn"); await page.getByTestId("composer-send").click();
    await expect(composer).toHaveValue("");
    await composer.fill(`${marker} draft`); await page.getByTestId("composer-send").click();
    const queued = page.locator('li[data-testid^="queued-"]').filter({ hasText: `${marker} draft` });
    await expect(queued).toBeVisible();
    const row = page.getByTestId((await queued.getAttribute("data-testid"))!);
    await row.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = row.getByRole("textbox", { name: "Edit queued message" });
    await editor.fill(marker); await editor.press("Enter");
    await expect(row).toContainText(marker);
    if (phase === "write") writeFileSync(join(profile!, "queue-audit.json"), JSON.stringify({ chatId: chat.id, chatName: chat.name, marker }));
    await page.reload(); await waitForNextApp(page);
    if (phase === "write") return;
    await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(chat.name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
    await expect(page.getByTestId("msg-agent").last()).toContainText(marker, { timeout: 45000 });
  } finally { writeFileSync(script, original); }
});
