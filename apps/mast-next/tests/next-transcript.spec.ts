import { expect, test } from "@playwright/test";
import { open, scenario } from "./next-helpers";

/** Every chat of the Cofactr scenario has your text, the agent's text, a tool call and a display card, served as transcript frames. */
test.describe("chat conversation", () => {
  test("each chat shows both sides of the conversation, its tool log and its card", async ({ page, request }) => {
    const sc = await scenario(request);
    // The bridge snapshot is the source of truth: other specs may archive chats.
    const expectedChats = sc.chats.length;
    expect(expectedChats).toBeGreaterThan(0);
    const w = await open(page);
    let checkedChats = 0;
    for (const c of sc.chats) {
      await page.getByTestId("next-app").focus();
      await page.keyboard.press("Control+k");
      await page.getByTestId("palette-input").fill(c.name);
      await page.getByTestId(`cmd-chat-${c.id}`).click();
      const pane = page.getByTestId(`chat-${c.id}`);
      await expect(pane.getByTestId("msg-you").first()).toBeVisible();
      await expect(pane.getByTestId("msg-agent").first()).toBeVisible();
      await expect(pane.getByTestId("log-fold").first()).toBeAttached();
      await expect(pane.locator(".mn-dc[data-kind]").first()).toBeVisible();
      await expect(pane.getByTestId("chat-transcript-note")).toHaveCount(0);
      checkedChats += 1;
    }
    expect(checkedChats).toBe(expectedChats);
    w.clean();
  });
});
