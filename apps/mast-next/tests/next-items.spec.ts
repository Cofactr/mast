import { expect, test } from "@playwright/test";
import { busiest, open, openProject, testBridge, testOrigin } from "./next-helpers";

const origin = { Origin: testOrigin };
const fixtureBridge = testBridge;
const projectUrl = `${fixtureBridge}/next/projects/${busiest.id}`;

test.describe.serial("item menu on the fixture store", () => {
  test.beforeEach(async ({ request }) => {
    const response = await request.get(`${fixtureBridge}/next/items/action`, { headers: origin });
    test.skip(response.status() === 404, "The fixture bridge needs an item endpoint refresh.");
  });
  test("adds, renames and completes a ticket", async ({ page, request }) => {
    const title = `Item menu ${Date.now()}`;
    const renamed = `${title} renamed`;
    await open(page);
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

  test("archives, deletes and restores a ticket", async ({ page, request }) => {
    const title = `Archive ticket ${Date.now()}`;
    await open(page);
    await openProject(page, busiest.id);
    await page.getByTestId(`actions-btn-${busiest.id}`).click();
    await page.getByTestId("act-child").click();
    await page.getByTestId("act-input").fill(title);
    await page.getByTestId("act-submit").click();
    let id = "";
    await expect.poll(async () => {
      const response = await request.get(projectUrl, { headers: origin });
      id = (await response.json()).tickets.find((ticket: { title: string }) => ticket.title === title)?.id ?? "";
      return id;
    }).not.toBe("");
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-archive-ticket").click();
    await expect(page.getByTestId(`row-${id}`)).toHaveCount(0);
    await page.getByTestId("board-archived-filter").click();
    await expect(page.getByTestId(`row-${id}`)).toBeVisible();
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-delete-ticket").click();
    await expect(page.getByTestId("act-delete-ticket")).toContainText("Press again");
    await page.getByTestId("act-delete-ticket").click();
    await page.getByTestId("ticket-deleted-toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId(`row-${id}`)).toBeVisible();
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-archive-ticket").click();
    await page.getByTestId("board-archived-filter").click();
    await expect(page.getByTestId(`row-${id}`)).toBeVisible();
  });

  test("renames, archives and restores a chat, then deletes and undoes", async ({ page, request }) => {
    const response = await request.get(projectUrl, { headers: origin });
    const chat = (await response.json()).chats.find((entry: { state: string; role: string | null }) => entry.state === "idle" && entry.role !== "reviewer");
    expect(chat).toBeTruthy();
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(chat.name);
    await page.getByTestId(`cmd-chat-${chat.id}`).click();
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-rename-chat").click();
    await page.getByTestId("act-input").fill("Renamed audit chat");
    await page.getByTestId("act-submit").click();
    await expect(page.getByTestId(`chat-${chat.id}`).locator("header b")).toHaveText("Renamed audit chat");
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-archive").click();
    await page.getByTestId("act-archive").click();
    await expect(page.getByTestId("chat-archived")).toContainText("Archived");
    await page.getByTestId("chat-archived").getByRole("button", { name: "Restore" }).click();
    await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-delete-chat").click();
    await expect(page.getByTestId("act-delete-chat")).toContainText("engine chat stays");
    await page.getByTestId("act-delete-chat").click();
    await page.getByTestId("chat-deleted-toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
  });

  test("archive requires a second press", async ({ page, request }) => {
    const readChats = async (): Promise<{ id: string; name: string; role: string | null }[]> => {
      const response = await request.get(projectUrl, { headers: origin });
      return (await response.json()).chats;
    };
    const chat = (await readChats()).find((c) => c.role === "reviewer");
    expect(chat).toBeTruthy();
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(chat!.name);
    await page.getByTestId(`cmd-chat-${chat!.id}`).click();
    await page
      .getByTestId("pane-chat")
      .getByRole("button", { name: /^Actions for / })
      .click();
    await page.getByTestId("act-archive").click();
    await expect(page.getByTestId("act-archive")).toContainText("Press again");
    expect((await readChats()).some((c) => c.id === chat!.id)).toBe(true);
    await page.getByTestId("act-archive").click();
    await expect.poll(async () => (await readChats()).some((c) => c.id === chat!.id)).toBe(false);
  });
});

test("renames and deletes a project without touching its folder", async ({ page, request }) => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
  const folder = mkdtempSync("/tmp/mast-next-delete-");
  const marker = `${folder}/keep.txt`;
  writeFileSync(marker, "keep project files");
  const projectId = crypto.randomUUID();
  const response = await request.post(`${fixtureBridge}/next/projects/create`, { headers: origin, data: { projectId, name: "New Project", executionRoot: folder, workflowVersionId: null, operationId: crypto.randomUUID() } });
  expect(response.ok()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-rename").click();
  await page.getByTestId("act-input").fill("Renamed project");
  await page.getByTestId("act-submit").click();
  await expect(page.getByTestId("project-title")).toHaveText("Renamed project");
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-delete-project").click();
  await expect(page.getByTestId("act-delete-project")).toContainText("Press again");
  expect((await request.get(`${fixtureBridge}/next/projects/${projectId}`, { headers: origin })).ok()).toBeTruthy();
  await page.getByTestId("act-delete-project").click();
  await expect.poll(async () => (await request.get(`${fixtureBridge}/next/projects/${projectId}`, { headers: origin })).status()).toBe(409);
  expect(readFileSync(marker, "utf8")).toBe("keep project files");
  await page.getByTestId("project-deleted-toast").getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await request.get(`${fixtureBridge}/next/projects/${projectId}`, { headers: origin })).status()).toBe(200);
  await expect(page.getByTestId("project-title")).toHaveText("Renamed project");
});

test("refuses to delete a project while its run is active", async ({ page }) => {
  await open(page);
  await openProject(page, busiest.id);
  await page.getByTestId(`actions-btn-${busiest.id}`).click();
  await page.getByTestId("act-delete-project").click();
  await page.getByTestId("act-delete-project").click();
  await expect(page.getByTestId("act-status")).toContainText("Stop the run first");
});

test("archives and restores a workflow and version", async ({ page, request }) => {
  const library = await (await request.get(`${fixtureBridge}/next/workflows`, { headers: origin })).json();
  const id = `audit-${crypto.randomUUID()}`;
  const versionId = `${id}-version`;
  const version = { ...library.versions[0], id: versionId, workflowId: id };
  const created = await request.post(`${fixtureBridge}/next/workflows/action`, { headers: origin, data: { type: "create", workflow: { id, name: "Audit workflow" }, version, operationId: crypto.randomUUID() } });
  expect(created.ok()).toBeTruthy();
  await open(page);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Workflows");
  await page.getByTestId("cmd-lib-store").click();
  const row = page.getByTestId(`lib-row-${id}`);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Archive version" }).click();
  await expect(page.getByTestId(`lib-version-${versionId}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await page.getByTestId(`lib-version-${versionId}`).getByRole("button", { name: "Unarchive version" }).click();
  await page.getByRole("button", { name: "Show active workflows" }).click();
  await row.getByRole("button", { name: "Delete workflow", exact: true }).click();
  await row.getByRole("button", { name: "Press again to delete workflow" }).click();
  await page.getByTestId("workflow-deleted-toast").getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
});
