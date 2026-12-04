import { test } from "node:test";
import { strict as assert } from "node:assert";
import { nextActions, NOT_YET } from "./next-actions.ts";
import type { NextCommand } from "./engine.ts";

const core = () =>
  ({
    global: {},
    projects: {
      p1: {
        project: { id: "p1", workflowId: "w1" },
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
  }, core);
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
  await assert.rejects(a.sendMessage("c1", "look", [{ uploadId: "u", fileName: "a.png", data: "A" }]), /Images/);
});
test("Stop is an interrupt command", async () => {
  const { a, sent } = make();
  assert.deepEqual(await a.stopChat("c1"), { status: "stopped" });
  assert.equal(sent[0].type, "interrupt");
});
test("starting a chat on a project or ticket starts a run of the project's workflow", async () => {
  const { a, sent } = make();
  await a.startChat({ target: { kind: "item", id: "t1" }, prompt: "Check the labels\nmore", config: { harness: "x", model: null, reasoning: null, modelOptions: {} }, worktree: "new" });
  assert.equal(sent[0].type, "startRun");
  const run = (sent[0].input as { run: { projectId: string; ticketId: string | null; workflowVersionId: string; title: string; state: string } }).run;
  assert.deepEqual([run.projectId, run.ticketId, run.workflowVersionId, run.title, run.state], ["p1", "t1", "v1", "Check the labels", "queued"]);
  await assert.rejects(a.startChat({ target: { kind: "project", id: "nope" }, prompt: "x", config: { harness: "", model: null, reasoning: null, modelOptions: {} }, worktree: "new" }), /no workflow/);
});
test("what the store cannot do yet says so and sends nothing", async () => {
  const { a, sent } = make();
  for (const call of [() => a.retryTurn("c", "e"), () => a.answerInput("c", "r", []), () => a.resumeRun("c"), () => a.dismissRun("c"), () => a.setItemDone("i", true), () => a.addChildItem({ kind: "project", id: "p" }, "t"), () => a.renameItem("i", "t"), () => a.archiveChat("c")])
    await assert.rejects(call(), new RegExp(NOT_YET.replace(".", "\\.")));
  assert.deepEqual(await a.interruptedRuns(), []);
  assert.equal(sent.length, 0);
});
