import { expect, test } from "@playwright/test";
import { busiest, open } from "./next-helpers";

test("searches the selected chat's checkout and clears results when the query changes", async ({page,request}) => {
  const response=await request.get(`http://127.0.0.1:5186/next/projects/${busiest.id}`, {headers:{Origin:"http://127.0.0.1:5184"}});
  expect(response.ok()).toBeTruthy();
  const fixture=await response.json();
  const chat=fixture.chats.find((entry: {ticketId:string|null})=>entry.ticketId)!;
  expect(chat).toBeTruthy();
  await open(page);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  await expect(page.getByTestId("pane-chat")).toBeVisible();
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("example");
  await expect(page.getByTestId("search-files")).toHaveAttribute("data-status","done");
  await expect(page.getByTestId("search-files")).toContainText("example.txt");
  await page.getByTestId("palette-input").fill("no-such-search-result-48372");
  await expect(page.getByTestId("search-files")).toHaveAttribute("data-status","done");
  await expect(page.getByTestId("search-files")).toContainText("No matches.");
});
