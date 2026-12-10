import { test } from "node:test";
import { strict as assert } from "node:assert";
import { adaptQueue, queueFromBridge } from "./queue-bridge.ts";

test("queue entries, their gates and refused sends read as the views draw them", () => {
  const a = adaptQueue({
    chatId: "c",
    items: [
      {
        id: "m1",
        text: "hi",
        attachments: ["a.png"],
        holdForTurnEnd: false,
        issuedBy: "d",
        issuedAt: 5,
        editedAt: null,
        deliveryGate: { kind: "editing", leaseId: "L", expiresAtMs: 9 },
      },
      {
        id: "m2",
        text: "yo",
        attachments: [],
        holdForTurnEnd: true,
        issuedBy: "d",
        issuedAt: 6,
        editedAt: 7,
        deliveryGate: { kind: "reviewRequired" },
      },
      {
        id: "m3",
        text: "x",
        attachments: [],
        holdForTurnEnd: false,
        issuedBy: "d",
        issuedAt: 8,
        editedAt: null,
        deliveryGate: { kind: "instructionContextResetRequired" },
      },
      { id: "m4", text: "plain", attachments: [], holdForTurnEnd: false, issuedBy: "d", issuedAt: 9, editedAt: null, deliveryGate: null },
    ],
    rejectedSends: [{ commandId: "k1", issuedAt: 3, message: "Needs a fresh session" }, "not an object"],
  });
  assert.deepEqual(
    a.rows.map((r) => r.gate?.kind ?? null),
    ["editing", "reviewRequired", "contextReset", null],
  );
  assert.equal(a.rows[0].attachments, 1);
  assert.equal(a.rows[1].editedAt, 7);
  assert.equal(a.rows[1].holdForTurnEnd, true);
  assert.deepEqual(a.rejected, [{ id: "k1", issuedAt: 3, message: "Needs a fresh session" }]);
});
test("move, remove, send now and steer are queue mutations with one operation id until done; an unapplied change says the queue changed", async () => {
  const sent: { action: string; toIndex: number | null; operationId: string }[] = [];
  let remove = 0;
  const q = queueFromBridge({
    watchQueue: () => () => {},
    mutateQueue: async (i) => {
      sent.push({ action: i.action, toIndex: i.toIndex, operationId: i.operationId });
      if (i.action === "remove") return { status: ++remove === 1 ? "confirmationRequired" : "done", applied: true };
      if (i.action === "move") return { status: "done", applied: false };
      return { status: i.action === "sendNow" ? "confirmationRequired" : "done", applied: true };
    },
  });
  assert.equal(q.canWrite, true);
  assert.equal(q.canEdit, false);
  assert.deepEqual(await q.remove("c", "m"), { status: "confirmationRequired" });
  assert.deepEqual(await q.remove("c", "m"), { status: "done" });
  assert.equal(sent[0].operationId, sent[1].operationId);
  assert.deepEqual(await q.sendNow("c", "m"), { status: "confirmationRequired" });
  await assert.rejects(q.move("c", "m", 2), /queue changed/);
  assert.equal(sent.find((x) => x.action === "move")?.toIndex, 2);
  await q.steer("c", "m");
  assert.equal(sent[sent.length - 1].action, "steerNow");
  await assert.rejects(q.beginEdit("c", "m"), /Not available in Mast Next yet/);
});
test("the queue reads through the bridge and says it is not available for changes", async () => {
  const seen: unknown[] = [];
  const q = queueFromBridge({ watchQueue: (_c, cb) => (setTimeout(() => cb({ chatId: "c", items: [], rejectedSends: [] }), 0), () => {}) });
  q.watch("c", (s) => seen.push(s));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 1);
  assert.equal(q.canWrite, false);
  assert.equal(q.canEdit, false);
  for (const call of [
    () => q.remove("c", "m"),
    () => q.move("c", "m", 0),
    () => q.steer("c", "m"),
    () => q.sendNow("c", "m"),
    () => q.beginEdit("c", "m"),
  ])
    await assert.rejects(call(), /Not available in Mast Next yet/);
});
test("edits use guarded operations and reject an already dispatched message", async () => {
  const sent: import("./generated/bridge/commands").QueueEdit[] = [];
  let missing = false;
  const q = queueFromBridge({
    watchQueue: () => () => {},
    editQueue: async input => {
      sent.push(input);
      return { status: "done", outcome: missing ? "missing" : input.action === "begin" ? "acquired" : "committed", leaseId: "lease", text: "before", currentText: null, expiresAtMs: null };
    },
  });
  const lease = await q.beginEdit("chat", "message");
  await q.finishEdit("chat", "message", lease.leaseId, "after", ["image"], [{ uploadId: "upload", fileName: "image.png", data: "YWJj" }]);
  assert.deepEqual(sent[1].retainedAttachments, ["image"]);
  assert.equal(sent[1].addedAttachments?.[0].uploadId, "upload");
  assert.ok(sent.every(operation => operation.operationId.length > 0 && operation.operationId.length <= 64));
  missing = true;
  await assert.rejects(q.beginEdit("chat", "message"), /Already sent/);
  await assert.rejects(q.finishEdit("chat", "message", lease.leaseId, "draft"), /Already sent/);
});
