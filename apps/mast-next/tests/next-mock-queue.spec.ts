import { expect, test } from "@playwright/test";
import { open, scenario } from "./next-helpers";

test("edits, undoes and removes a queued message", async ({ page, request }) => {
  test.setTimeout(90_000);
  const chat = (await scenario(request)).chats.find((entry) => entry.role === "reviewer")!;
  expect(chat).toBeTruthy();
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  const composer = page.getByTestId("composer-input");
  await composer.fill("[mock:slow] Start a paced mock turn");
  await page.getByTestId("composer-send").click();
  // The first send clears its draft on acknowledgement; wait before typing the next one.
  await expect(composer).toHaveValue("");
  await composer.fill("Queued message before edit");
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
