import { expect, test } from "@playwright/test";
import { open, openProject, testBridge, testOrigin } from "./next-helpers";

test("approving a plan creates tickets and their dependencies", async ({ page, request }) => {
  test.setTimeout(90_000);
  const headers = { Origin: testOrigin };
  const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
  const preset = library.versions.find((version: { id: string }) => version.id === "fixture-cofactr-version");
  expect(preset).toBeTruthy();
  const version = structuredClone(preset);
  version.id = `plan-ticket-test-${crypto.randomUUID()}`;
  version.definition.nodes.planning.harness = "mock";
  version.definition.nodes.planning.model = "mock-1";
  version.definition.nodes.planning.prompt = "plan-ticket-approval-fixture";
  version.definition.nodes.planning.chatKey = "planner";
  const saved = await request.post(`${testBridge}/next/workflows/action`, {
    headers, data: { type: "saveVersion", version, operationId: crypto.randomUUID() },
  });
  expect(saved.ok()).toBeTruthy();
  const projectId = crypto.randomUUID();
  const created = await request.post(`${testBridge}/next/projects/create`, {
    headers, data: { projectId, name: `Plan ticket approval ${projectId}`, executionRoot: "/private/tmp", workflowVersionId: version.id, operationId: crypto.randomUUID() },
  });
  expect(created.ok()).toBeTruthy();
  const existingId = crypto.randomUUID();
  const existing = await request.post(`${testBridge}/next/items/action`, {
    headers, data: { type: "addTicket", operationId: crypto.randomUUID(), dependencies: [], ticket: { id: existingId, projectId, title: "Previously existing ticket", nodeId: null, group: "Queued", status: "queued", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } },
  });
  expect(existing.ok()).toBeTruthy();
  const snapshot = async () => (await request.get(`${testBridge}/next/projects/${projectId}`, { headers })).json();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-start-chat").click();
  const start = page.getByTestId("start-chat");
  await start.getByTestId("start-prompt").fill("Plan the fixture project");
  await start.getByTestId("start-submit").click();
  await expect(start).toHaveCount(0);
  let askId = "";
  await expect.poll(async () => {
    const state = await snapshot();
    const ask = state.asks.find((entry: { nodeId: string; resolution: unknown }) => entry.nodeId === "approve-plan" && !entry.resolution);
    askId = ask?.id ?? "";
    return askId;
  }, { timeout: 30_000 }).not.toBe("");
  expect((await snapshot()).tickets).toHaveLength(1);
  await page.getByTestId("tab-inbox").click();
  const toggle = page.getByTestId(`ix-group-toggle-${projectId}`);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const card = page.getByTestId("pane-inbox").locator(`[data-id="${askId}"]`);
  await expect(card.getByLabel("Title for foundation")).toHaveValue("Build the foundation");
  await expect(card.getByLabel("Title for interface")).toHaveValue("Build the interface");
  await card.getByLabel("Note to planner").fill("Keep the foundation");
  await card.getByRole("button", { name: "Request changes" }).click();
  await expect(card.getByLabel("Title for interface")).toHaveValue("Build the revised interface", { timeout: 30_000 });
  expect((await snapshot()).tickets).toHaveLength(1);
  await card.getByRole("button", { name: "Remove foundation" }).press("Enter");
  await expect(card.getByLabel("Title for foundation")).toHaveCount(0);
  await card.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(card.getByLabel("Title for foundation")).toHaveValue("Build the foundation");
  await card.getByRole("button", { name: "Add ticket" }).press("Enter");
  await expect(card.locator("fieldset")).toHaveCount(3);
  await card.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(card.locator("fieldset")).toHaveCount(2);
  await card.getByRole("button", { name: "Dependencies for interface (1)" }).press("Enter");
  const dependency = card.getByRole("group", { name: "interface" }).getByRole("checkbox", { name: "Build the foundation" });
  await dependency.uncheck();
  await card.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(dependency).toBeChecked();
  await card.getByLabel("Title for interface").fill("Build another interface");
  await card.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(card.getByLabel("Title for interface")).toHaveValue("Build the revised interface");
  await card.getByLabel("Title for interface").fill("Build the approved interface");
  await card.getByLabel("Description for interface").fill("Add the approved interface.");
  await card.getByTestId(`option-${askId}-approved`).click();
  await expect.poll(async () => (await snapshot()).tickets.length).toBe(3);
  const state = await snapshot();
  const foundation = state.tickets.find((ticket: { title: string }) => ticket.title === "Build the foundation");
  const interfaceTicket = state.tickets.find((ticket: { title: string }) => ticket.title === "Build the approved interface");
  expect(foundation).toBeTruthy();
  expect(interfaceTicket).toBeTruthy();
  expect(interfaceTicket.description).toBe("Add the approved interface.");
  expect(state.dependencies).toContainEqual({ ticketId: interfaceTicket.id, dependsOnTicketId: foundation.id });
  await expect.poll(async () => (await snapshot()).runs.some((run: { ticketId: string | null }) => run.ticketId === foundation.id)).toBe(true);
  expect((await snapshot()).runs.some((run: { ticketId: string | null }) => run.ticketId === existingId)).toBe(false);
});

test("a 50-ticket proposal keeps dependency controls bounded", async ({ page, request }) => {
  test.setTimeout(90_000);
  const headers = { Origin: testOrigin };
  const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
  const version = structuredClone(library.versions.find((entry: { id: string }) => entry.id === "fixture-cofactr-version"));
  version.id = `plan-ticket-budget-${crypto.randomUUID()}`;
  version.definition.nodes.planning.harness = "mock";
  version.definition.nodes.planning.model = "mock-1";
  version.definition.nodes.planning.prompt = "plan-ticket-budget-fixture";
  version.definition.nodes.planning.chatKey = "planner";
  expect((await request.post(`${testBridge}/next/workflows/action`, { headers, data: { type: "saveVersion", version, operationId: crypto.randomUUID() } })).ok()).toBeTruthy();
  const projectId = crypto.randomUUID();
  expect((await request.post(`${testBridge}/next/projects/create`, { headers, data: { projectId, name: `Plan ticket budget ${projectId}`, executionRoot: "/private/tmp", workflowVersionId: version.id, operationId: crypto.randomUUID() } })).ok()).toBeTruthy();
  const snapshot = async () => (await request.get(`${testBridge}/next/projects/${projectId}`, { headers })).json();
  await open(page);
  await openProject(page, projectId);
  await page.getByTestId(`actions-btn-${projectId}`).click();
  await page.getByTestId("act-start-chat").click();
  await page.getByTestId("start-chat").getByTestId("start-prompt").fill("Plan the budget fixture");
  await page.getByTestId("start-chat").getByTestId("start-submit").click();
  let askId = "";
  await expect.poll(async () => {
    const state = await snapshot();
    askId = state.asks.find((ask: { nodeId: string; resolution: unknown }) => ask.nodeId === "approve-plan" && !ask.resolution)?.id ?? "";
    return askId;
  }, { timeout: 30_000 }).not.toBe("");
  const start = Date.now();
  await page.getByTestId("tab-inbox").click();
  const toggle = page.getByTestId(`ix-group-toggle-${projectId}`);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const card = page.getByTestId("pane-inbox").locator(`[data-id="${askId}"]`);
  await expect(card.locator("fieldset")).toHaveCount(50, { timeout: 10_000 });
  expect(Date.now() - start).toBeLessThan(10_000);
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await card.getByRole("button", { name: "Dependencies for t0 (0)" }).click();
  await expect(card.getByRole("checkbox")).toHaveCount(49);
});
