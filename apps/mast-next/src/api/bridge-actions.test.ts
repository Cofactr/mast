import { test } from "node:test";
import { strict as assert } from "node:assert";
import { bridgeActions } from "./bridge-actions.ts";

test("a retry of the same text reuses its message id; new text gets a new one", async () => {
  const ids: string[] = [];
  let fail = true;
  const a = bridgeActions({
    sendMessage: async (i) => {
      ids.push(i.messageId);
      if (fail) throw { code: "failed", message: "no" };
      return { status: "queued" };
    },
  });
  await assert.rejects(a.sendMessage("c1", "hi"));
  fail = false;
  assert.deepEqual(await a.sendMessage("c1", "hi"), { status: "queued" });
  await a.sendMessage("c1", "hi");
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
});
test("writes that have not landed say so in plain words", async () => {
  const a = bridgeActions({});
  await assert.rejects(a.stopChat("c1"), /yet/);
  await assert.rejects(a.sendMessage("c1", "x"), /yet/);
});
test("stop passes the bridge's confirmation answers through", async () => {
  let n = 0;
  const a = bridgeActions({ interruptChat: async () => ({ status: ++n === 1 ? "confirmationRequired" : "stopped" }) });
  assert.deepEqual(await a.stopChat("c1"), { status: "confirmationRequired" });
  assert.deepEqual(await a.stopChat("c1"), { status: "stopped" });
});
test("an answer goes to respondToInput with the request id and labels", async () => {
  let got: unknown;
  const a = bridgeActions({
    respondToInput: async (i) => {
      got = i;
      return { status: "sent" };
    },
  });
  await a.answerInput("c1", "r1", [{ questionId: "q", labels: ["Yes"] }]);
  assert.deepEqual(got, { chatId: "c1", requestId: "r1", answers: [{ questionId: "q", labels: ["Yes"] }] });
});
test("a project launch starts on its top item with a stable operation id; a rejection is final", async () => {
  const sent: { itemId: string; operationId: string; worktree: unknown }[] = [];
  let mode: "throw" | "rejected" | "ok" = "throw";
  const items = [
    { id: "root", projectId: "p", isProject: true, parentId: null },
    { id: "leaf", projectId: "p", isProject: false, parentId: "root" },
  ] as never;
  const a = bridgeActions(
    {
      startChat: async (i) => {
        sent.push({ itemId: i.itemId, operationId: i.operationId, worktree: i.worktree });
        if (mode === "throw") throw { code: "failed", message: "x" };
        if (mode === "rejected")
          return { chatId: "", messageId: "", commandId: "", executionRoot: "", state: "rejected", detail: "No such model" };
        return { chatId: "c9", messageId: "", commandId: "", executionRoot: "", state: "started" };
      },
    },
    () => items,
  );
  const req = {
    target: { kind: "project", id: "p" } as const,
    prompt: "Fix the Dock label",
    config: { harness: "codex", model: "m", reasoning: "high", modelOptions: {} },
    worktree: "new" as const,
  };
  await assert.rejects(a.startChat(req));
  mode = "rejected";
  await assert.rejects(a.startChat(req), /No such model/);
  mode = "ok";
  assert.deepEqual(await a.startChat(req), { chatId: "c9" });
  assert.equal(sent[0].itemId, "root");
  assert.deepEqual(sent[0].worktree, { type: "createNew", name: "fix-the-dock-label" });
  assert.equal(sent[0].operationId, sent[1].operationId);
  assert.notEqual(sent[1].operationId, sent[2].operationId);
});
test("a confirmation resends the same operation id; a finished action starts a new one", async () => {
  const ops: string[] = [];
  let answer: "confirmationRequired" | "done" = "confirmationRequired";
  const a = bridgeActions({ setItemStatus: async (_i, _s, op) => (ops.push(op), { status: answer }) });
  assert.equal((await a.setItemDone("i1", true)).status, "confirmationRequired");
  answer = "done";
  assert.equal((await a.setItemDone("i1", true)).status, "done");
  await a.setItemDone("i1", true);
  assert.equal(ops[0], ops[1]);
  assert.notEqual(ops[1], ops[2]);
});
test("a child on a project goes under the project's top item", async () => {
  let parent = "";
  const items = [{ id: "root", projectId: "p", isProject: true, parentId: null }] as never;
  const a = bridgeActions({ createChildItem: async (p) => ((parent = p), { status: "done", itemId: "n" }) }, () => items);
  await a.addChildItem({ kind: "project", id: "p" }, "Check it");
  assert.equal(parent, "root");
});
test("attachments ride along, and a retry keeps the same message id and upload ids", async () => {
  const seen: { messageId: string; attachments?: { uploadId: string }[] }[] = [];
  let fail = true;
  const a = bridgeActions({
    sendMessage: async (i) => {
      seen.push(i);
      if (fail) throw { code: "failed", message: "no" };
      return { status: "sent" };
    },
  });
  const files = [{ uploadId: "u1", fileName: "a.png", data: "AAA" }];
  await assert.rejects(a.sendMessage("c1", "look", files));
  fail = false;
  await a.sendMessage("c1", "look", files);
  assert.equal(seen[0].messageId, seen[1].messageId);
  assert.equal(seen[1].attachments?.[0].uploadId, "u1");
});
test("retry passes the chat and error entry to the bridge and returns its answer", async () => {
  const got: string[] = [];
  const a = bridgeActions({ retryErroredTurn: async (c, e) => (got.push(c, e), { retried: false }) });
  assert.deepEqual(await a.retryTurn("c1", "e1"), { retried: false });
  assert.deepEqual(got, ["c1", "e1"]);
});
test("interrupted runs list, resume and dismiss go to the bridge", async () => {
  const log: string[] = [];
  const a = bridgeActions({
    interruptedRuns: async () => [{ chatId: "c1", interruptedAtMs: 1, outcome: "exhausted" }],
    resumeInterruptedRun: async (c) => (log.push(`resume ${c}`), { resumed: true }),
    dismissInterruptedRun: async (c) => void log.push(`dismiss ${c}`),
  });
  assert.equal((await a.interruptedRuns()).length, 1);
  assert.deepEqual(await a.resumeRun("c1"), { resumed: true });
  await a.dismissRun("c1");
  assert.deepEqual(log, ["resume c1", "dismiss c1"]);
});
