import { expect, test } from "@playwright/test";
import { open, scenario } from "./next-helpers";

// Run with MAST_NEXT_MOCK_TURN_DELAY_MS=3000 and a rebuilt fixture bridge.
test("shows the edit limitation and removes a message queued behind a paced mock turn", async ({ page, request }) => {
  test.skip(!process.env.MAST_NEXT_MOCK_TURN_DELAY_MS, "Set MAST_NEXT_MOCK_TURN_DELAY_MS for the fixture bridge.");
  test.setTimeout(90_000);
  const chat = (await scenario(request)).chats.find((entry) => entry.role === "reviewer")!;
  expect(chat).toBeTruthy();
  await open(page);
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  const composer = page.getByTestId("composer-input");
  await composer.fill("Start a paced mock turn");
  await page.getByTestId("composer-send").click();
  await composer.fill("Queued message before edit");
  await page.getByTestId("composer-send").click();
  const row = page.locator('li[data-testid^="queued-"]').filter({ hasText: "Queued message before edit" });
  await expect(row).toBeVisible();
  await expect(row.getByText("Not available in Mast Next yet")).toBeVisible();
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(row.getByRole("button", { name: "Press again to remove" })).toBeVisible();
  await row.getByRole("button", { name: "Press again to remove" }).click();
  await expect(row).toHaveCount(0);
});
