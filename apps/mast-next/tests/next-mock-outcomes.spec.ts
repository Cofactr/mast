import { expect, test } from "@playwright/test";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { busiest, open, openProject, testBridge, testOrigin } from "./next-helpers";

const headers = { Origin: testOrigin };
const operation = () => crypto.randomUUID();
const getProject = async (request: any, projectId: string) => {
  const response = await request.get(`${testBridge}/next/projects/${projectId}`, { headers });
  expect(response.ok()).toBeTruthy();
  return response.json();
};

async function startPlanning(request: any, prompt = "[mock:outcome=plan_ready]") {
  const suffix = crypto.randomUUID();
  const projectId = `project-${suffix}`;
  const workflowId = `workflow-${suffix}`;
  const versionId = `version-${suffix}`;
  const definition = JSON.parse(readFileSync(resolve(process.cwd(), "../../crates/workflow/tests/fixtures/cofactr-project.json"), "utf8"));
  definition.nodes.planning.harness = "mock";
  definition.nodes.planning.model = "mock-1";
  definition.nodes.planning.prompt = prompt;
  const created = await request.post(`${testBridge}/next/workflows/action`, { headers, data: {
    type: "create", workflow: { id: workflowId, name: `Mock planning ${suffix}` },
    version: { id: versionId, workflowId, definition, layout: null }, operationId: operation(),
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const project = await request.post(`${testBridge}/next/projects/create`, { headers, data: {
    projectId, name: `Mock planning ${suffix}`, executionRoot: "/private/tmp", workflowVersionId: versionId, operationId: operation(),
  } });
  expect(project.ok(), await project.text()).toBeTruthy();
  const runId = `run-${suffix}`;
  const start = await request.post(`${testBridge}/next/command`, { headers, data: { type: "startRun", input: {
    operationId: operation(), config: { harness: "mock", model: "mock-1" },
    run: { id: runId, projectId, ticketId: null, workflowVersionId: versionId, title: "Plan", state: "queued", currentNode: null, cwd: null, parentRunId: null, parentExecutionId: null, generation: 0, loopCounts: {}, startedAt: null, elapsedMs: null, panels: [] },
  } } });
  expect(start.ok(), await start.text()).toBeTruthy();
  let ask: any;
  await expect.poll(async () => {
    const snapshot = await getProject(request, projectId);
    ask = snapshot.asks.find((entry: any) => entry.runId === runId && entry.nodeId === "approve-plan" && !entry.resolution);
    return !!ask;
  }, { timeout: 45_000 }).toBeTruthy();
  expect(ask.title).toContain("Approve plan");
  return { projectId, ask };
}

test("mock planning reaches the plan approval gate", async ({ request, page }) => {
  test.setTimeout(90_000);
  const { projectId } = await startPlanning(request);
  await open(page);
  await openProject(page, projectId);
  await expect(page.getByTestId("project-hub")).toBeVisible();
});

// Product gap: approving a plan currently routes to fan-out over existing tickets;
// neither the planner outcome nor the approval creates tickets in the store.
test.fixme("approving a plan creates its tickets", async ({ request }) => {
  const { projectId, ask } = await startPlanning(request, "Plan one ticket for the fixture. [mock:outcome=plan_ready]");
  expect((await getProject(request, projectId)).tickets).toHaveLength(0);
  await answer(request, ask);
  await expect.poll(async () => (await getProject(request, projectId)).tickets.length).toBeGreaterThan(0);
});

async function send(request: any, path: string, data: unknown) {
  const response = await request.post(`${testBridge}${path}`, { headers, data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
async function answer(request: any, ask: any) {
  const option = ask.options[0];
  await send(request, "/next/command", { type: "answerAsk", input: {
    askId: ask.id, operationId: operation(), resolution: { key: option.key, label: option.label, by: "Fixture" },
  } });
}

test("planner holds a running ticket and resumes it after another plan change", async ({ request, page }) => {
  test.setTimeout(120_000);
  const suffix = crypto.randomUUID();
  const projectId = `project-${suffix}`;
  const workflowId = `workflow-${suffix}`;
  const versionId = `version-${suffix}`;
  const runId = `run-${suffix}`;
  const target = `target-${suffix}`;
  const source = `source-${suffix}`;
  const resumer = `resumer-${suffix}`;
  const definition = {
    version: 2, name: "mock-hold", title: "Mock hold", trigger: { kind: "manual" }, start: "planning",
    nodes: {
      planning: { kind: "agent", title: "Planning", harness: "mock", prompt: "[mock:outcome=ready]", outcomes: ["ready"], chatKey: "planner", stayOpen: true, chatLifetime: "project" },
      approval: { kind: "gate", title: "Approve plan", tp: "approve", outcomes: ["approved"] },
      tickets: { kind: "fanout", title: "Tickets", over: "tickets", as: "ticket", concurrency: 3, body: { entry: "slow", scope: "ticket" }, outcomes: ["all_done"] },
      slow: { kind: "agent", title: "Running ticket", harness: "mock", prompt: "[mock:slow] [mock:outcome=done]", outcomes: ["done", "no_slow"], chatKey: "ticket", when: { flag: "slow", text: "Slow ticket" } },
      sourceGate: { kind: "gate", title: "File change", tp: "approve", outcomes: ["approved"] },
      file: { kind: "agent", title: "File plan change", harness: "mock", prompt: "[mock:outcome=done] [mock:plan-change]", outcomes: ["done"], chatKey: "ticket" },
      heldGate: { kind: "gate", title: "After hold", tp: "approve", outcomes: ["approved"] },
      ticketDone: { kind: "end", title: "Ticket done", result: "success" },
      done: { kind: "end", title: "Done", result: "success" },
    },
    edges: [
      { from: "planning", on: "ready", to: "approval" }, { from: "approval", on: "approved", to: "tickets" },
      { from: "tickets", on: "all_done", to: "done" }, { from: "slow", on: "done", to: "heldGate" },
      { from: "slow", on: "no_slow", to: "sourceGate" }, { from: "sourceGate", on: "approved", to: "file" },
      { from: "file", on: "done", to: "ticketDone" }, { from: "heldGate", on: "approved", to: "ticketDone" },
    ],
    signals: [{ from: "file", to: "planning", payload: { type: "planChange" } }],
  };
  await send(request, "/next/workflows/action", { type: "create", workflow: { id: workflowId, name: `Mock hold ${suffix}` }, version: { id: versionId, workflowId, definition, layout: null }, operationId: operation() });
  await send(request, "/next/projects/create", { projectId, name: `Mock hold ${suffix}`, executionRoot: "/private/tmp", workflowVersionId: versionId, operationId: operation() });
  for (const [id, flags] of [[target, ["slow"]], [source, []], [resumer, []]] as [string, string[]][]) {
    await send(request, "/next/items/action", { type: "addTicket", operationId: operation(), dependencies: [], ticket: { id, projectId, title: id, nodeId: null, group: "queued", status: "queued", flags, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
  }
  const scriptPath = process.env.MAST_NEXT_MOCK_SCRIPT!;
  const base = readFileSync(scriptPath, "utf8");
  const script = (response: object) => writeFileSync(scriptPath, JSON.stringify([{ promptContains: "filed a plan change", response }, ...JSON.parse(base)]));
  script({ decision: "applied", summary: "Fixture hold", holds: [{ ticketId: target, reason: "Wait for the plan" }] });
  try {
    await send(request, "/next/command", { type: "startRun", input: { operationId: operation(), config: { harness: "mock", model: "mock-1" }, run: { id: runId, projectId, ticketId: null, workflowVersionId: versionId, title: "Plan", state: "queued", currentNode: null, cwd: null, parentRunId: null, parentExecutionId: null, generation: 0, loopCounts: {}, startedAt: null, elapsedMs: null, panels: [] } } });
    let snapshot: any;
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return snapshot.asks.some((a: any) => a.runId === runId && a.nodeId === "approval" && !a.resolution); }, { timeout: 30_000 }).toBeTruthy();
    await answer(request, snapshot.asks.find((a: any) => a.runId === runId && a.nodeId === "approval" && !a.resolution));
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return snapshot.asks.some((a: any) => a.ticketId === source && a.nodeId === "sourceGate" && !a.resolution) && snapshot.asks.some((a: any) => a.ticketId === resumer && a.nodeId === "sourceGate" && !a.resolution) && snapshot.nodeExecutions.some((e: any) => e.nodeId === "slow" && e.state === "running" && snapshot.runs.some((r: any) => r.id === e.runId && r.ticketId === target)); }, { timeout: 30_000 }).toBeTruthy();
    await answer(request, snapshot.asks.find((a: any) => a.ticketId === source && a.nodeId === "sourceGate" && !a.resolution));
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return !!snapshot.tickets.find((t: any) => t.id === target)?.hold; }, { timeout: 25_000 }).toBeTruthy();
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return snapshot.nodeExecutions.some((e: any) => e.nodeId === "slow" && e.state === "completed" && snapshot.runs.some((r: any) => r.id === e.runId && r.ticketId === target)); }, { timeout: 25_000 }).toBeTruthy();
    expect(snapshot.asks.some((a: any) => a.ticketId === target && a.nodeId === "heldGate")).toBeFalsy();
    const change = snapshot.planChanges.find((c: any) => c.ticketId === source);
    expect(change).toBeTruthy();
    await open(page);
    await openProject(page, projectId);
    await expect(page.getByTestId(`plan-change-summary-${change.id}`)).toHaveText("Fixture plan change");
    script({ decision: "applied", summary: "Fixture resume", resumes: [target] });
    await answer(request, snapshot.asks.find((a: any) => a.ticketId === resumer && a.nodeId === "sourceGate" && !a.resolution));
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return !snapshot.tickets.find((t: any) => t.id === target)?.hold && snapshot.asks.some((a: any) => a.ticketId === target && a.nodeId === "heldGate" && !a.resolution); }, { timeout: 30_000 }).toBeTruthy();
  } finally { writeFileSync(scriptPath, base); }
});

async function openReviewFixture(request: any, page: any) {
  test.setTimeout(90_000);
  const suffix = crypto.randomUUID();
  const projectId = `project-${suffix}`;
  const workflowId = `workflow-${suffix}`;
  const versionId = `version-${suffix}`;
  const runId = `run-${suffix}`;
  const ticketId = `ticket-${suffix}`;
  const finding = `Fixture finding ${suffix}`;
  const definition = {
    version: 2, name: "mock-review", title: "Mock review", trigger: { kind: "manual" }, start: "planning",
    nodes: {
      planning: { kind: "agent", title: "Planning", harness: "mock", prompt: "[mock:outcome=ready]", outcomes: ["ready"], chatKey: "planner", stayOpen: true, chatLifetime: "project" },
      tickets: { kind: "fanout", title: "Tickets", over: "tickets", as: "ticket", concurrency: 1, body: { entry: "build", scope: "ticket" }, outcomes: ["all_done"] },
      build: { kind: "agent", title: "Build fixture", harness: "mock", workspace: "worktree", prompt: "[mock:outcome=done]", outcomes: ["done"], chatKey: "ticket" },
      review: { kind: "review", title: "Review fixture", tp: "review", inputs: ["work"], reviewer: { type: "agent-then-human", harness: "mock", model: "mock-1" }, outcomes: ["approved", "changes_requested"] },
      ticketDone: { kind: "end", title: "Ticket done", result: "success" },
      done: { kind: "end", title: "Done", result: "success" },
    },
    edges: [ { from: "planning", on: "ready", to: "tickets" }, { from: "tickets", on: "all_done", to: "done" }, { from: "build", on: "done", to: "review" }, { from: "review", on: "approved", to: "ticketDone" }, { from: "review", on: "changes_requested", to: "ticketDone" } ],
  };
  await send(request, "/next/workflows/action", { type: "create", workflow: { id: workflowId, name: `Mock review ${suffix}` }, version: { id: versionId, workflowId, definition, layout: null }, operationId: operation() });
  // The isolated bridge's scenario owns this repository; no user checkout is touched.
  const fixtureSnapshot = await getProject(request, busiest.id);
  const fixtureRoot = fixtureSnapshot.runs.find((run: any) => run.id === "fixture-cofactr-run")?.cwd;
  expect(fixtureRoot).toBeTruthy();
  const reviewRoot = mkdtempSync("/tmp/mast-next-review-repo-");
  cpSync(fixtureRoot, reviewRoot, { recursive: true });
  await send(request, "/next/projects/create", { projectId, name: `Mock review ${suffix}`, executionRoot: reviewRoot, workflowVersionId: versionId, operationId: operation() });
  await send(request, "/next/items/action", { type: "addTicket", operationId: operation(), dependencies: [], ticket: { id: ticketId, projectId, title: ticketId, nodeId: null, group: "queued", status: "queued", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
  const scriptPath = process.env.MAST_NEXT_MOCK_SCRIPT!;
  const reviewBase = readFileSync(scriptPath, "utf8");
  writeFileSync(scriptPath, JSON.stringify([{ promptContains: "Review the ticket checkout", response: { outcome: "approved", findings: [{ file: "fixture.txt", line: 1, severity: "major", text: finding }] } }]));
  try {
    await send(request, "/next/command", { type: "startRun", input: { operationId: operation(), config: { harness: "mock", model: "mock-1" }, run: { id: runId, projectId, ticketId: null, workflowVersionId: versionId, title: "Plan", state: "queued", currentNode: null, cwd: null, parentRunId: null, parentExecutionId: null, generation: 0, loopCounts: {}, startedAt: null, elapsedMs: null, panels: [] } } });
    let snapshot: any;
    await expect.poll(async () => { snapshot = await getProject(request, projectId); return snapshot.asks.some((a: any) => a.ticketId === ticketId && a.nodeId === "review" && !a.resolution); }, { timeout: 30_000 }).toBeTruthy();
    const reviewAsk = snapshot.asks.find((a: any) => a.ticketId === ticketId && a.nodeId === "review" && !a.resolution);
    expect(snapshot.tickets.find((ticket: any) => ticket.id === ticketId)).toMatchObject({ nodeId: "review", status: "waiting" });
    expect(reviewAsk).toBeTruthy();
    expect(snapshot.evidence.some((entry: any) => entry.ticketId === ticketId && entry.details?.kind === "findings" && entry.details.findings.some((item: any) => item.text === finding))).toBeTruthy();
    await open(page);
    await page.getByTestId("tab-inbox").click();
    const toggles = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await toggles.count()) await toggles.first().click();
    await page.getByTestId(`evidence-${reviewAsk.id}`).click();
    await expect(page.getByTestId("evidence-pane")).toBeVisible();
    return finding;
  } finally { writeFileSync(scriptPath, reviewBase); }
}

test("a mock reviewer records findings on a ticket review", async ({ request, page }) => {
  await openReviewFixture(request, page);
});

test("the review screen shows the ticket's recorded finding", async ({ request, page }) => {
  const finding = await openReviewFixture(request, page);
  const pane = page.getByTestId("evidence-pane");
  await expect(pane.getByRole("heading", { name: "General" }).locator("..")).toContainText(finding);
  await expect(pane).toContainText("fixture.txt:1");
  await expect(pane).toContainText("No diff yet");
  await expect(pane).not.toContainText(/printer/i);
});
