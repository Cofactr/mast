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
  const saved = await request.post(`${testBridge}/next/workflows/action`, {
    headers, data: { type: "saveVersion", version, operationId: crypto.randomUUID() },
  });
  expect(saved.ok()).toBeTruthy();
  const projectId = crypto.randomUUID();
  const created = await request.post(`${testBridge}/next/projects/create`, {
    headers, data: { projectId, name: `Plan ticket approval ${projectId}`, executionRoot: "/private/tmp", workflowVersionId: version.id, operationId: crypto.randomUUID() },
  });
  expect(created.ok()).toBeTruthy();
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
  expect((await snapshot()).tickets).toHaveLength(0);
  await page.getByTestId("tab-inbox").click();
  const toggle = page.getByTestId(`ix-group-toggle-${projectId}`);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const card = page.getByTestId("pane-inbox").locator(`[data-id="${askId}"]`);
  await expect(card).toContainText("Build the foundation");
  await expect(card).toContainText("Build the interface");
  await card.getByTestId(`option-${askId}-approved`).click();
  await expect.poll(async () => (await snapshot()).tickets.length).toBe(2);
  const state = await snapshot();
  const foundation = state.tickets.find((ticket: { title: string }) => ticket.title === "Build the foundation");
  const interfaceTicket = state.tickets.find((ticket: { title: string }) => ticket.title === "Build the interface");
  expect(foundation).toBeTruthy();
  expect(interfaceTicket).toBeTruthy();
  expect(state.dependencies).toContainEqual({ ticketId: interfaceTicket.id, dependsOnTicketId: foundation.id });
});
