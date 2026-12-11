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
    await expect(page.getByTestId(`row-${id}`)).toContainText(renamed, { timeout: 1000 });
    await page.screenshot({ path: "/tmp/next-run-state-rename-after.png" });
    const doneGroup = page.getByTestId("group-toggle-merged");
    if (await doneGroup.getAttribute("aria-expanded") === "false") await doneGroup.click();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(`Ticket actions: ${renamed}`);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("item-menu")).toBeVisible();
    await expect(page.locator(":focus")).toHaveAttribute("role", "menuitem");
    await page.getByTestId("act-done").click();
    await expect
      .poll(async () => {
        const response = await request.get(projectUrl, { headers: origin });
        const snapshot = await response.json();
        return snapshot.tickets.find((ticket: { id: string }) => ticket.id === id)?.status;
      })
      .toBe("done");
    await expect(page.getByTestId("group-merged").getByTestId(`row-${id}`)).toBeVisible({ timeout: 1000 });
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
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-delete-ticket").click();
    await page.getByTestId("act-delete-ticket").click();
    await expect(page.getByTestId(`row-${id}`)).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await page.getByTestId("cmd-recently-deleted").click();
    await page.getByLabel("Search deleted items").fill(title);
    await page.getByTestId(`deleted-ticket-${id}`).getByRole("button", { name: "Restore" }).click();
    await expect(page.getByTestId(`row-${id}`)).toBeVisible();
    await page.getByTestId(`actions-btn-${id}`).click();
    await page.getByTestId("act-delete-ticket").click();
    await page.getByTestId("act-delete-ticket").click();
    await expect(page.getByTestId(`row-${id}`)).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await page.getByTestId("cmd-recently-deleted").click();
    await page.getByLabel("Search deleted items").fill(title);
    const deleted = page.getByTestId(`deleted-ticket-${id}`);
    await deleted.getByRole("button", { name: "Delete permanently" }).click();
    await deleted.getByRole("button", { name: "Press again to delete permanently" }).click();
    await expect(deleted).toHaveCount(0);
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
    await expect(page.getByTestId(`chat-${chat.id}`).locator(":scope > header > b")).toHaveText("Renamed audit chat");
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-archive").click();
    await page.getByTestId("act-archive").click();
    await expect(page.getByTestId("chat-archived")).toContainText("Archived");
    await page.getByTestId("chat-archived").getByRole("button", { name: "Restore" }).click();
    await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-delete-chat").click();
    await expect(page.getByTestId("act-delete-chat")).toBeVisible();
    expect((await (await request.get(projectUrl, { headers: origin })).json()).chats.some((entry: { id: string }) => entry.id === chat.id)).toBe(true);
    await page.getByTestId("act-delete-chat").click();
    await page.getByTestId("chat-deleted-toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
    await page.getByTestId("pane-chat").getByRole("button", { name: /^Actions for / }).click();
    await page.getByTestId("act-delete-chat").click();
    await page.getByTestId("act-delete-chat").click();
    await expect(page.getByTestId("chat-missing")).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.getByTestId("cmd-recently-deleted").click();
    await page.getByLabel("Search deleted items").fill("Renamed audit chat");
    await page.getByTestId(`deleted-chat-${chat.id}`).getByRole("button", { name: "Restore" }).click();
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
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-delete-project").click();
  await page.getByTestId("act-delete-project").click();
  await expect.poll(async () => (await request.get(`${fixtureBridge}/next/projects/${projectId}`, { headers: origin })).status()).toBe(409);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Recently deleted");
  await page.getByTestId("cmd-recently-deleted").click();
  await page.getByLabel("Search deleted items").fill("Renamed project");
  await page.getByTestId(`deleted-project-${projectId}`).getByRole("button", { name: "Restore" }).click();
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
  await row.getByRole("button", { name: "Archive workflow" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await row.getByRole("button", { name: "Unarchive workflow" }).click();
  await page.getByRole("button", { name: "Show active workflows" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Delete workflow", exact: true }).click();
  await row.getByRole("button", { name: "Press again to delete workflow" }).click();
  await page.getByTestId("workflow-deleted-toast").getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
  const versionRow = page.getByTestId(`lib-version-${versionId}`);
  await versionRow.getByRole("button", { name: "Delete version", exact: true }).click();
  await versionRow.getByRole("button", { name: "Press again to delete version" }).click();
  await expect(versionRow).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByTestId("cmd-recently-deleted").click();
  await page.getByLabel("Search deleted items").fill("Audit workflow");
  await page.getByTestId(`deleted-workflowVersion-${versionId}`).getByRole("button", { name: "Restore" }).click();
  await expect(versionRow).toBeVisible();
});

test("a ticket without a run stays not started", async ({ page, request }) => {
  const library = await (await request.get(`${fixtureBridge}/next/workflows`, { headers: origin })).json();
  const workflow = library.versions.find((version: { workflowId: string }) => version.workflowId === "cofactr-project");
  expect(workflow).toBeTruthy();
  const projectId = crypto.randomUUID();
  const created = await request.post(`${fixtureBridge}/next/projects/create`, { headers: origin, data: { projectId, name: "Unstarted audit project", executionRoot: "/private/tmp", workflowVersionId: workflow.id, operationId: crypto.randomUUID() } });
  expect(created.ok()).toBeTruthy();
  const id = `ticket-${crypto.randomUUID()}`;
  const added = await request.post(`${fixtureBridge}/next/items/action`, { headers: origin, data: { type: "addTicket", operationId: crypto.randomUUID(), dependencies: [], ticket: { id, projectId, title: "Unstarted ticket", nodeId: null, group: "queued", status: "queued", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } });
  expect(added.ok()).toBeTruthy();
  await open(page);
  const global = await (await request.get(`${fixtureBridge}/next/global`, { headers: origin })).json();
  const working = global.chats.filter((chat: { state: string; waitingOnAskId: string | null }) => chat.state === "working" && !chat.waitingOnAskId).length;
  await expect(page.getByTestId("v-working")).toHaveText(String(working));
  await expect(page.getByTestId(`region-${projectId}`)).toHaveAttribute("data-status", "idle");
  await openProject(page, projectId);
  await expect(page.getByTestId("stage-plan")).toContainText("Not started");
  await expect(page.getByTestId("group-queued").getByTestId(`row-${id}`)).toBeVisible();
  await expect(page.getByTestId(`row-${id}`)).toBeVisible();
  await expect(page.getByTestId(`row-${id}`)).not.toContainText("Building");
  await page.screenshot({ path: "/tmp/next-run-state-unstarted-after.png" });
});

test("permanently deletes a recently deleted project after confirmation", async ({ page, request }) => {
  const { mkdtempSync } = await import("node:fs");
  const projectId = crypto.randomUUID();
  const response = await request.post(`${fixtureBridge}/next/projects/create`, { headers: origin, data: { projectId, name: "Disposable project", executionRoot: mkdtempSync("/tmp/mast-next-delete-"), workflowVersionId: null, operationId: crypto.randomUUID() } });
  expect(response.ok()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-delete-project").click();
  await page.getByTestId("act-delete-project").click();
  await expect(page.getByTestId("project-deleted-toast")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByTestId("cmd-recently-deleted").click();
  const dialog = page.getByTestId("recently-deleted");
  await dialog.getByLabel("Search deleted items").fill("Disposable project");
  const row = dialog.getByTestId(`deleted-project-${projectId}`);
  await row.getByRole("button", { name: "Delete permanently" }).click();
  await expect(row.getByRole("button", { name: "Press again to delete permanently" })).toBeVisible();
  await row.getByRole("button", { name: "Press again to delete permanently" }).click();
  await expect(row).toHaveCount(0);
  await dialog.getByRole("button", { name: "Empty Recently deleted" }).click();
  await expect(dialog.getByRole("button", { name: "Press again to empty Recently deleted" })).toBeVisible();
});

test("archives a project and restores it from the keyboard palette", async ({ page, request }) => {
  const projectId = crypto.randomUUID();
  const name = `Archive project ${projectId.slice(0, 8)}`;
  const response = await request.post(`${fixtureBridge}/next/projects/create`, { headers: origin, data: { projectId, name, executionRoot: process.cwd(), workflowVersionId: null, operationId: crypto.randomUUID() } });
  expect(response.ok()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await expect(page.getByTestId("act-archive-project")).toBeVisible();
  await page.screenshot({ path: "/tmp/next-basic-project-archive.png" });
  await page.getByTestId("act-archive-project").click();
  await expect(page.getByTestId(`region-title-${projectId}`)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("next-app")).toHaveAttribute("data-shortcuts-ready", "true");
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(name);
  const command = page.getByTestId(`cmd-unarchive-project:${projectId}`);
  await expect(command).toBeVisible();
  await page.screenshot({ path: "/tmp/next-basic-project-unarchive.png" });
  await command.click();
  await expect(page.getByTestId("project-title")).toHaveText(name);
});


test("duplicates project settings without tickets", async ({ page, request }) => {
  const projectId = crypto.randomUUID();
  const name = `Original project ${projectId.slice(0, 8)}`;
  const response = await request.post(`${fixtureBridge}/next/projects/create`, { headers: origin, data: { projectId, name, executionRoot: process.cwd(), workflowVersionId: null, operationId: crypto.randomUUID() } });
  expect(response.ok()).toBeTruthy();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await expect(page.getByTestId("act-duplicate-project")).toBeVisible();
  await page.screenshot({ path: "/tmp/next-basic-project-duplicate.png" });
  await page.getByTestId("act-duplicate-project").click();
  let duplicateId = "";
  await expect.poll(async () => {
    const global = await (await request.get(`${fixtureBridge}/next/global`, { headers: origin })).json();
    duplicateId = global.map.projects.find((entry: { project: { name: string } }) => entry.project.name === `Copy of ${name}`)?.project.id ?? "";
    return duplicateId;
  }).not.toBe("");
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(`Copy of ${name}`);
  await page.getByTestId(`cmd-project:${duplicateId}`).click();
  await expect(page.getByTestId("project-title")).toHaveText(`Copy of ${name}`);
  const copy = await (await request.get(`${fixtureBridge}/next/projects/${duplicateId}`, { headers: origin })).json();
  expect(copy.tickets).toHaveLength(0);
  expect(copy.runs).toHaveLength(0);
});
