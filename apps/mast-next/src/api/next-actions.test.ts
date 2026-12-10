import { test } from "node:test";
import { strict as assert } from "node:assert";
import { nextActions, NOT_YET } from "./next-actions.ts";
import type { NextCommand } from "./engine.ts";

const core = () =>
  ({
    global: { chats: [{ id: "chat" }] },
    projects: {
      p1: {
        project: { id: "p1", workflowId: "w1" },
        projectWorkflow: { effectiveVersionId: "v1" },
        workflowVersions: [{ id: "v1", workflowId: "w1" }],
        tickets: [{ id: "t1" }],
      },
    },
  }) as never;
const make = (fail = false) => {
  const sent: NextCommand[] = [];
  const a = nextActions(async (c) => {
    sent.push(c);
    if (fail) throw new Error("x");
    return { status: "done" };
  }, core, {
    listHarnesses: async () => [], listModels: async () => [],
    watchProject: (_id, callback) => { queueMicrotask(() => callback({ ...core().projects.p1, chatSessions: [{ runId: (sent.at(-1)!.input as { run: { id: string } }).run.id, chatKey: "planner", chatId: "chat" }] } as never)); return () => {}; },
  });
  return { a, sent };
};

test("a message goes as a sendMessage command, the same operation id on a retry", async () => {
  const sent: NextCommand[] = [];
  let fail = true;
  const a = nextActions(async (c) => {
    sent.push(c);
    if (fail) throw new Error("no");
    return { status: "done" };
  }, core);
  await assert.rejects(a.sendMessage("c1", "hi"));
  fail = false;
  assert.deepEqual(await a.sendMessage("c1", "hi"), { status: "sent" });
  assert.equal((sent[0].input as { operationId: string }).operationId, (sent[1].input as { operationId: string }).operationId);
  assert.equal(sent[1].type, "sendMessage");
  const image = { uploadId: "u", fileName: "a.png", data: "YWJj" };
  fail = true;
  await assert.rejects(a.sendMessage("c1", "look", [image]));
  fail = false;
  await a.sendMessage("c1", "look", [image]);
  assert.deepEqual(sent[2], sent[3]);
  assert.deepEqual((sent[3].input as { attachments: unknown[] }).attachments, [image]);
});
test("Stop is an interrupt command", async () => {
  const { a, sent } = make();
  assert.deepEqual(await a.stopChat("c1"), { status: "stopped" });
  assert.equal(sent[0].type, "interrupt");
});
test("starting a chat on a project or ticket starts a run of the project's workflow", async () => {
  const { a, sent } = make();
  await a.startChat({
    target: { kind: "item", id: "t1" },
    prompt: "Check the labels\nmore",
    config: { harness: "x", model: null, reasoning: null, modelOptions: {} },
    worktree: "new",
  });
  assert.equal(sent[0].type, "startRun");
  // the picked agent and model go with the run
  assert.deepEqual((sent[0].input as { config: unknown }).config, { harness: "x", model: null, reasoning: null, modelOptions: {} });
  const run = (
    sent[0].input as { run: { projectId: string; ticketId: string | null; workflowVersionId: string; title: string; state: string } }
  ).run;
  assert.deepEqual(
    [run.projectId, run.ticketId, run.workflowVersionId, run.title, run.state],
    ["p1", "t1", "v1", "Check the labels", "queued"],
  );
  await assert.rejects(
    a.startChat({
      target: { kind: "project", id: "nope" },
      prompt: "x",
      config: { harness: "", model: null, reasoning: null, modelOptions: {} },
      worktree: "new",
    }),
    /Workflow required/,
  );
});
test("what the store cannot do yet says so and sends nothing", async () => {
  const { a, sent } = make();
  for (const call of [
    () => a.setItemDone("i", true),
    () => a.addChildItem({ kind: "project", id: "p" }, "t"),
    () => a.renameItem("i", "t"),
    () => a.archiveChat("c"),
  ])
    await assert.rejects(call(), new RegExp(NOT_YET.replace(".", "\\.")));
  assert.deepEqual(await a.interruptedRuns(), []);
  assert.equal(sent.length, 0);
});

test("answering an agent's question is a respondToInput command with one operation id per answer, reused on a retry", async () => {
  const sent: NextCommand[] = [];
  let fail = true;
  const a = nextActions(async (c) => {
    sent.push(c);
    if (fail) throw new Error("no");
    return { status: "done" };
  }, core);
  const answers = [{ questionId: "q1", labels: ["Yes"] }];
  await assert.rejects(a.answerInput("c1", "r1", answers));
  fail = false;
  assert.deepEqual(await a.answerInput("c1", "r1", answers), { status: "sent" });
  const ids = sent.map((c) => (c.input as { operationId: string }).operationId);
  assert.equal(ids[0], ids[1]);
  assert.equal(sent[1].type, "respondToInput");
  assert.deepEqual((sent[1].input as { answers: unknown }).answers, answers);
  await a.answerInput("c1", "r1", answers);
  assert.notEqual((sent[2].input as { operationId: string }).operationId, ids[1]);
});
test("the agent and model lists come from the runtime's catalogue: only installed, enabled agents, with their models' options", async () => {
  const a = nextActions(async () => ({ status: "done" }), core, {
    listHarnesses: async () => [
      {
        id: "codex",
        name: "Codex",
        supportsSteering: true,
        steeringMode: "x",
        reasoningLevels: ["high"],
        installed: true,
        canInstall: false,
        enabled: null,
      },
      {
        id: "off",
        name: "Off",
        supportsSteering: false,
        steeringMode: "x",
        reasoningLevels: [],
        installed: true,
        canInstall: false,
        enabled: false,
      },
      {
        id: "gone",
        name: "Gone",
        supportsSteering: false,
        steeringMode: "x",
        reasoningLevels: [],
        installed: false,
        canInstall: true,
        enabled: true,
      },
    ],
    listModels: async (h) => [
      {
        id: `${h}-m`,
        label: "M",
        description: null,
        reasoningLevels: ["low", "high"],
        options: [{ id: "ctx", label: "Context", choices: [{ id: "1m", label: "1M" }], defaultChoice: "1m" }],
      },
    ],
  });
  assert.deepEqual(await a.harnesses(), [{ id: "codex", label: "Codex" }]);
  const m = await a.models("codex");
  assert.equal(m[0].id, "codex-m");
  assert.deepEqual(m[0].options[0].choices, [{ id: "1m", label: "1M" }]);
});

test("retry, resume and dismiss are commands with one operation id each; the interrupted list is the runtime's", async () => {
  const sent: NextCommand[] = [];
  const a = nextActions(async (c) => (sent.push(c), { status: "done" }), core, {
    listHarnesses: async () => [],
    listModels: async () => [],
    interruptedRuns: async () => [
      { chatId: "c1", interruptedAtMs: 5, outcome: "exhausted" },
      { chatId: "c2", interruptedAtMs: 6, outcome: "weird" },
    ],
  });
  assert.deepEqual(await a.retryTurn("c1", "e1"), { retried: true });
  assert.deepEqual(await a.resumeRun("c1"), { resumed: true });
  await a.dismissRun("c2");
  assert.deepEqual(
    sent.map((c) => c.type),
    ["retryErroredTurn", "resumeInterruptedRun", "dismissInterruptedRun"],
  );
  assert.deepEqual(sent[0].input, {
    chatId: "c1",
    errorEntryId: "e1",
    operationId: (sent[0].input as { operationId: string }).operationId,
  });
  assert.deepEqual(await a.interruptedRuns(), [
    { chatId: "c1", interruptedAtMs: 5, outcome: "exhausted" },
    { chatId: "c2", interruptedAtMs: 6, outcome: "stale" },
  ]);
});

test("starting uses the selected effective version and refuses unattached projects", async () => {
  const sent: NextCommand[] = [];
  let selected: { effectiveVersionId: string } | null = null;
  const actions = nextActions(
    async (command) => {
      sent.push(command);
      return { status: "done" };
    },
    core,
    {
      projectWorkflow: async () => selected,
      watchProject: (_id, callback) => { queueMicrotask(() => callback({ ...core().projects.p1, chatSessions: [{ runId: (sent.at(-1)!.input as { run: { id: string } }).run.id, chatKey: "planner", chatId: "chat" }] } as never)); return () => {}; },
      listHarnesses: async () => [],
      listModels: async () => [],
    },
  );
  const request = {
    target: { kind: "project" as const, id: "p1" },
    prompt: "Start",
    config: { harness: "x", model: null, reasoning: null, modelOptions: {} },
    worktree: "new" as const,
  };
  await assert.rejects(actions.startChat(request), /Workflow required/);
  assert.equal(sent.length, 0);
  selected = { effectiveVersionId: "effective-v2" };
  await actions.startChat(request);
  assert.equal((sent[0].input as { run: { workflowVersionId: string } }).run.workflowVersionId, "effective-v2");
});
test("a new chat on a plan is one startSideChat command, the same operation id on a retry; nothing is sent to the planner", async () => {
  const sent: NextCommand[] = [];
  let fail = true;
  const a = nextActions(async (c) => {
    sent.push(c);
    if (fail) throw new Error("x");
    return { status: "done", chatId: "side-chat" } as never;
  }, core);
  const req = { projectId: "p1", plannerChatId: "planner", prompt: "Continue", harness: "mock", model: null };
  await assert.rejects(a.startSideChat(req));
  fail = false;
  assert.deepEqual(await a.startSideChat(req), { chatId: "side-chat" });
  assert.deepEqual(
    sent.map((c) => c.type),
    ["startSideChat", "startSideChat"],
  );
  const [first, second] = sent.map((c) => c.input as { operationId: string; plannerChatId: string; projectId: string });
  assert.equal(first.operationId, second.operationId);
  assert.equal(second.plannerChatId, "planner");
  assert.equal(second.projectId, "p1");
});

test("planner wait is bounded and retry does not start another run", async () => {
  const sent: NextCommand[] = [];
  let watches = 0;
  let stops = 0;
  const original = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: () => void) => { queueMicrotask(callback); return 0; }) as typeof setTimeout;
  try {
    const actions = nextActions(async (command) => { sent.push(command); return { status: "done" }; }, core, {
      listHarnesses: async () => [], listModels: async () => [],
      watchProject: () => { watches++; return () => { stops++; }; },
    });
    const request = { target: { kind: "project" as const, id: "p1" }, prompt: "Plan", config: { harness: "x", model: null, reasoning: null, modelOptions: {} }, worktree: "new" as const };
    await assert.rejects(actions.startChat(request), /Chat still starting/);
    assert.equal(watches, 1);
    assert.equal(stops, 1);
    await assert.rejects(actions.startChat(request), /Chat still starting/);
    assert.equal(watches, 2);
    assert.equal(stops, 2);
    assert.equal(sent.length, 1);
  } finally { globalThis.setTimeout = original; }
});
