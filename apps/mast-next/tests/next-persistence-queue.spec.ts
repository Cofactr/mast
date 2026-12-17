import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { open, scenario, waitForNextApp } from "./next-helpers";

test("edited queued message survives reload and reaches the mock chat", async ({ page, request }) => {
  test.setTimeout(90000);
  const chat = (await scenario(request)).chats.find((entry) => entry.role === "reviewer")!;
  const marker = `Audit queued message ${crypto.randomUUID()}`;
  const script = process.env.MAST_NEXT_MOCK_SCRIPT!, original = readFileSync(script, "utf8");
  writeFileSync(script, JSON.stringify([{ promptContains: marker, response: "Received: {{prompt}}" }, ...JSON.parse(original)]));
  try {
    await open(page); await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(chat.name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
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
    await page.reload(); await waitForNextApp(page);
    await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(chat.name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
    await expect(page.getByTestId("chat-line")).toContainText(marker, { timeout: 45000 });
    await expect(page.getByTestId("msg-agent").last()).toContainText(marker, { timeout: 45000 });
  } finally { writeFileSync(script, original); }
});
