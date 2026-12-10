import { expect, test } from "@playwright/test";
import { open, scenario } from "./next-helpers";

for (const pendingDraft of [false, true]) {
test(pendingDraft ? "preserves a draft typed before acknowledgement and edits it in the queue" : "edits, undoes and removes a queued message after acknowledgement", async ({ page, request }) => {
  test.setTimeout(90_000);
  const chat = (await scenario(request)).chats.find((entry) => entry.role === "reviewer")!;
  expect(chat).toBeTruthy();
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  const composer = page.getByTestId("composer-input");
  const send = page.getByTestId("composer-send");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  let release = () => {};
  let acknowledged = Promise.resolve();
  if (pendingDraft) {
    let ready = () => {};
    acknowledged = new Promise<void>((resolve) => { ready = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/next/command", async (route) => {
      const command = route.request().postDataJSON();
      if (command?.type === "sendMessage" && command.input.text.includes("[mock:slow]")) {
        const response = await route.fetch();
        ready();
        await held;
        await route.fulfill({ response });
      } else await route.continue();
    });
    await page.getByTestId("composer-file").setInputFiles({ name: "sent.png", mimeType: "image/png", buffer: png });
    await expect(page.getByTestId("composer-files")).toContainText("sent.png");
  }
  await composer.fill("[mock:slow] Start a paced mock turn");
  await send.click();
  if (pendingDraft) {
    try {
      await acknowledged;
      await expect(send).toBeDisabled();
      await composer.fill("Queued message before edit");
      await page.getByTestId("composer-file").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: png });
      await expect(page.getByTestId("composer-files")).toContainText("draft.png");
    } finally { release(); }
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue("Queued message before edit");
    await expect(page.getByTestId("composer-files")).toContainText("draft.png");
    await expect(page.getByTestId("composer-files")).not.toContainText("sent.png");
  } else {
    // The first send clears its draft on acknowledgement; wait before typing the next one.
    await expect(composer).toHaveValue("");
    await composer.fill("Queued message before edit");
  }
  await page.getByTestId("composer-send").click();
  const queued = page.locator('li[data-testid^="queued-"]').filter({ hasText: "Queued message before edit" });
  await expect(queued).toBeVisible();
  const row = page.getByTestId((await queued.getAttribute("data-testid"))!);
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = row.getByRole("textbox", { name: "Edit queued message" });
  await editor.fill("Queued message after edit");
  await editor.press("Enter");
  await expect(row).toContainText("Queued message after edit");
  await row.getByRole("button", { name: "Undo" }).click();
  await expect(row).toContainText("Queued message before edit");
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(row.getByRole("button", { name: "Press again to remove" })).toBeVisible();
  await row.getByRole("button", { name: "Press again to remove" }).click();
  await expect(row).toHaveCount(0);
});
}
