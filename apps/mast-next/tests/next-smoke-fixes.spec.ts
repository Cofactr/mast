import { expect, test } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { busiest, open, openProject, testBridge, testOrigin } from "./next-helpers";

mkdirSync("/tmp/next-smoke-screens", { recursive: true });
const headers = { Origin: testOrigin };
const op = () => crypto.randomUUID();
async function setup(request: any, executionRoot = "/private/tmp") {
  const id = crypto.randomUUID();
  const projectId = `smoke-${id}`, workflowId = `wf-${id}`, versionId = `v-${id}`;
  const definition = JSON.parse(readFileSync(resolve(process.cwd(), "../../crates/workflow/tests/fixtures/cofactr-project.json"), "utf8"));
  definition.nodes.planning.harness = "mock"; definition.nodes.planning.model = "mock-1";
  definition.nodes.planning.prompt = "Smoke planner";
  definition.nodes.implement.harness = "mock"; definition.nodes.implement.model = "mock-1"; definition.nodes.implement.prompt = "Smoke ticket";
  const send = async (path: string, data: unknown) => { const r = await request.post(`${testBridge}${path}`, { headers, data }); expect(r.ok(), await r.text()).toBeTruthy(); };
  await send("/next/workflows/action", { type: "create", workflow: { id: workflowId, name: "Smoke workflow" }, version: { id: versionId, workflowId, definition, layout: null }, operationId: op() });
  await send("/next/projects/create", { projectId, name: "Smoke planning", executionRoot, workflowVersionId: versionId, operationId: op() });
  return { projectId, send };
}
const snapshot = async (request: any, projectId: string) => (await request.get(`${testBridge}/next/projects/${projectId}`, { headers })).json();

test("planning starts with task, parses prose JSON and renders markdown", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { projectId, send } = await setup(request);
  const ticketId = `ticket-${crypto.randomUUID()}`;
  await send("/next/items/action", { type: "addTicket", operationId: op(), dependencies: [], ticket: { id: ticketId, projectId, title: "Readable ticket title", description: "Ticket details", nodeId: null, group: "queued", status: "queued", flags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
  const scriptPath = process.env.MAST_NEXT_MOCK_SCRIPT!; const base = readFileSync(scriptPath, "utf8");
  writeFileSync(scriptPath, JSON.stringify([{ promptContains: "Smoke planner", response: "Received: {{prompt}}\n\n**Bold** and `inline`\n\n- First item\n- Second item\n\n```json\n{\"outcome\":\"has_questions\"}\n```" }, ...JSON.parse(base)]));
  try {
    await open(page); await openProject(page, projectId);
    const row = page.getByTestId(`row-${ticketId}`); await expect(row).toContainText("Readable ticket title");
    await expect(row).not.toContainText(ticketId); await expect(row.getByText("Agent choice")).toBeVisible();
    await expect(page.getByTestId("board-archived-filter")).toBeVisible();
    await page.screenshot({ path: "/tmp/next-smoke-screens/after-board.png" });
    await page.getByTestId("start-planning").click();
    await expect(page.getByRole("dialog")).toContainText("Start planning on Smoke planning");
    await page.getByLabel("What should the plan cover?").fill("Build a useful smoke plan");
    await page.getByTestId("start-harness").selectOption("mock");
    await page.screenshot({ path: "/tmp/next-smoke-screens/after-start.png" });
    await page.getByTestId("start-submit").click();
    await expect.poll(async () => (await snapshot(request, projectId)).asks.some((a: any) => a.title === "Answer the Human Doc questions"), { timeout: 45_000 }).toBeTruthy();
    await expect(page.getByTestId("msg-agent").last()).toContainText("Build a useful smoke plan");
    await expect(page.getByTestId("msg-agent").last().locator("b")).toHaveText("Bold");
    await expect(page.getByTestId("msg-agent").last().locator("p code")).toHaveText("inline");
    await expect(page.getByTestId("msg-agent").last().locator("li")).toHaveCount(2);
    await expect(page.getByTestId("msg-agent").last().locator("pre code")).toContainText("has_questions");
    await page.screenshot({ path: "/tmp/next-smoke-screens/after-chat.png" });
    expect((await snapshot(request, projectId)).asks.some((a: any) => a.title === "Which outcome?")).toBeFalsy();
  } finally { writeFileSync(scriptPath, base); }
});

test("missing outcome offers neutral choices and explains the reply", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { projectId } = await setup(request);
  const scriptPath = process.env.MAST_NEXT_MOCK_SCRIPT!; const base = readFileSync(scriptPath, "utf8");
  writeFileSync(scriptPath, JSON.stringify([{ promptContains: "Smoke planner", response: "I need more information." }, ...JSON.parse(base)]));
  try {
    await open(page); await openProject(page, projectId); await page.getByTestId("start-planning").click();
    await page.getByTestId("start-prompt").fill("Investigate"); await page.getByTestId("start-harness").selectOption("mock"); await page.getByTestId("start-submit").click();
    let ask: any;
    await expect.poll(async () => { ask = (await snapshot(request, projectId)).asks.find((a: any) => a.title === "Which outcome?"); return !!ask; }, { timeout: 45_000 }).toBeTruthy();
    await page.getByTestId("tab-inbox").click();
    const card = page.getByTestId("inbox-item").filter({ has: page.getByTestId(`option-${ask.id}-${ask.options[0].key}`) });
    await expect(card).toContainText("The agent did not select a declared outcome");
    await expect(card).toContainText("I need more information.");
    await card.click();
    for (const option of ask.options) await expect(card.getByTestId(`option-${ask.id}-${option.key}`)).not.toHaveClass(/primary/);
    await card.scrollIntoViewIfNeeded(); await card.screenshot({ path: "/tmp/next-smoke-screens/after-outcome.png", animations: "disabled" });
  } finally { writeFileSync(scriptPath, base); }
});

test("ticket Start creates a run and supplies the ticket task", async ({ page, request }) => {
  test.setTimeout(90_000);
  const fixture = await snapshot(request, busiest.id);
  const fixtureRoot = fixture.runs.find((run: any) => run.id === "fixture-cofactr-run")?.cwd;
  expect(fixtureRoot).toBeTruthy();
  const executionRoot = mkdtempSync("/tmp/mast-next-smoke-repo-");
  cpSync(fixtureRoot, executionRoot, { recursive: true });
  const { projectId, send } = await setup(request, executionRoot);
  const ticketId = `ticket-${crypto.randomUUID()}`;
  await send("/next/items/action", { type: "addTicket", operationId: op(), dependencies: [], ticket: { id: ticketId, projectId, title: "Ticket start title", description: "Ticket start details", nodeId: null, group: "queued", status: "queued", flags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
  await send("/next/items/action", { type: "setTicketChatConfig", ticketId, config: { harness: "mock", model: "mock-1", reasoning: null, modelOptions: {} }, operationId: op() });
  const scriptPath = process.env.MAST_NEXT_MOCK_SCRIPT!; const base = readFileSync(scriptPath, "utf8");
  writeFileSync(scriptPath, JSON.stringify([{ promptContains: "Smoke ticket", response: "Received: {{prompt}}\n```json\n{\"outcome\":\"pushed\"}\n```" }, ...JSON.parse(base)]));
  try {
    await open(page); await openProject(page, projectId);
    await page.getByTestId(`actions-btn-${ticketId}`).click();
    await page.getByTestId("act-start-chat").click();
    await expect(page.getByTestId("start-chat")).toHaveCount(0);
    await expect.poll(async () => (await snapshot(request, projectId)).runs.some((r: any) => r.ticketId === ticketId), { timeout: 30_000 }).toBeTruthy();
    await expect(page.getByTestId("msg-agent").last()).toContainText("Ticket start title", { timeout: 45_000 });
    await expect(page.getByTestId("msg-agent").last()).toContainText("Ticket start details");
  } finally { writeFileSync(scriptPath, base); }
});
