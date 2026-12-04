import { expect, test } from "@playwright/test";
import { busiest, open, openProject, scenario, writable } from "./next-helpers";

const origin = { Origin: "http://127.0.0.1:5180" };
const projectUrl = `http://127.0.0.1:5185/next/projects/${busiest.id}`;

test.describe.serial("item menu on the fixture store", () => {
  test("adds, renames and completes a ticket", async ({ page, request }) => {
    const title = `Item menu ${Date.now()}`;
    const renamed = `${title} renamed`;
    await open(page);
    await writable(page);
    await openProject(page, busiest.id);
    await page.getByTestId(`actions-btn-${busiest.id}`).click();
    await page.getByTestId("act-child").click();
    await page.getByTestId("act-input").fill(title);
    await page.getByTestId("act-submit").click();
    let id = "";
    await expect
      .poll(async () => {
        const response = await request.get(projectUrl, { headers: origin });
        const snapshot = await response.json();
        id = snapshot.tickets.find((ticket: { title: string }) => ticket.title === title)?.id ?? "";
        return id;
      })
      .not.toBe("");
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-rename").click();
    await page.getByTestId("act-input").fill(renamed);
    await page.getByTestId("act-submit").click();
    await expect
      .poll(async () => {
        const response = await request.get(projectUrl, { headers: origin });
        const snapshot = await response.json();
        return snapshot.tickets.find((ticket: { id: string }) => ticket.id === id)?.title;
      })
      .toBe(renamed);
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-done").click();
    await expect
      .poll(async () => {
        const response = await request.get(projectUrl, { headers: origin });
        const snapshot = await response.json();
        return snapshot.tickets.find((ticket: { id: string }) => ticket.id === id)?.status;
      })
      .toBe("done");
  });

  test("archive requires a second press", async ({ page, request }) => {
    const chat = (await scenario(request)).chats.find((c) => c.role === "reviewer");
    expect(chat).toBeTruthy();
    await open(page);
    await writable(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(chat!.name);
    await page.getByTestId(`cmd-chat-${chat!.id}`).click();
    await page.getByTestId(`actions-btn-${chat!.id}`).click();
    await page.getByTestId("act-archive").click();
    await expect(page.getByTestId("act-archive")).toContainText("Press again");
    expect((await scenario(request)).chats.some((c) => c.id === chat!.id)).toBe(true);
    await page.getByTestId("act-archive").click();
    await expect.poll(async () => (await scenario(request)).chats.some((c) => c.id === chat!.id)).toBe(false);
  });
});
