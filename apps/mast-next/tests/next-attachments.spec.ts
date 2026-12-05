import { expect, test } from "@playwright/test";
import { open, scenario, setReadOnly } from "./next-helpers";

async function requireAttachments(request: import("@playwright/test").APIRequestContext) {
  const bridge = process.env.VITE_MAST_NEXT_BRIDGE ?? "http://127.0.0.1:5185";
  const response = await request.post(`${bridge}/next/command`, {
    data: { type: "sendMessage", input: { chatId: "attachment-capability-probe", text: "", operationId: "attachment-probe", attachments: [] } },
  });
  const body = await response.text();
  test.skip(body.includes("unknown field") && body.includes("attachments"), "The fixture bridge predates attachment support.");
}

test.beforeAll(async ({ request }) => { await requireAttachments(request); });

test("send images from the picker, paste and drop through the real fixture bridge", async ({ page, request }) => {
  const sc = await scenario(request);
  const chat = sc.chats.find((entry) => entry.role === "reviewer")!;
  const watch = await open(page);
  await setReadOnly(page, false);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeVisible();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await page.getByTestId("composer-file").setInputFiles({ name: "picker.png", mimeType: "image/png", buffer: png });
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["paste"], "paste.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true }));
    const dropped = new DataTransfer();
    dropped.items.add(new File(["drop"], "drop.png", { type: "image/png" }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: dropped, bubbles: true, cancelable: true }));
  });
  const files = page.getByTestId("composer-files");
  await expect(files.locator("li")).toHaveCount(3);
  await composer.fill("Please inspect these images");
  const sent = page.waitForRequest((r) => r.url().endsWith("/next/command") && r.method() === "POST" && r.postDataJSON()?.type === "sendMessage");
  await page.getByTestId("composer-send").click();
  const command = (await sent).postDataJSON();
  expect(command.input.attachments.map((file: { fileName: string }) => file.fileName).sort()).toEqual(["drop.png", "paste.png", "picker.png"]);
  expect(new Set(command.input.attachments.map((file: { uploadId: string }) => file.uploadId)).size).toBe(3);
  await expect(files).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveValue("");
  await setReadOnly(page, true);
  watch.clean();
});

test("an image above 24 MB is refused before sending", async ({ page, request }) => {
  const sc = await scenario(request);
  const chat = sc.chats.find((entry) => entry.role === "reviewer")!;
  await open(page);
  await setReadOnly(page, false);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  await page.getByTestId("composer-file").setInputFiles({ name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(24 * 1024 * 1024 + 1) });
  await expect(page.getByText("That image is over 24 MB.")).toBeVisible();
  await expect(page.getByTestId("composer-files")).toHaveCount(0);
  await setReadOnly(page, true);
});
