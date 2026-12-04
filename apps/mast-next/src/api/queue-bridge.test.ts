import { test } from "node:test";
import { strict as assert } from "node:assert";
import { adaptQueue, queueFromBridge } from "./queue-bridge.ts";

test("queue items, their gates and rejected sends read as the views draw them", () => {
  const a = adaptQueue({
    chatId: "c",
    items: [
      {
        id: "m1",
        text: "hi",
        attachments: ["a.png"],
        issuedBy: "d",
        issuedAt: 5,
        deliveryGate: {
          kind: "editing",
          leaseId: "L",
          ownerDeviceId: "d",
          ownerInstanceId: "i",
          acquiredAtMs: 1,
          expiresAtMs: 9,
          baseTextHash: "h",
        },
      },
      {
        id: "m2",
        text: "yo",
        issuedBy: "d",
        issuedAt: 6,
        editedAt: 7,
        deliveryGate: { kind: "reviewRequired", previousLeaseId: "L", ownerDeviceId: "d", sinceMs: 1, baseTextHash: "h" },
      },
      {
        id: "m3",
        text: "x",
        issuedBy: "d",
        issuedAt: 8,
        deliveryGate: { kind: "instructionContextResetRequired", harness: "codex", revisionId: "r", revisionHash: "h", sinceMs: 1 },
      },
    ],
    rejectedSends: [
      {
        commandId: "k1",
        messageId: "m9",
        issuedAt: 3,
        message: "Needs a fresh session",
        request: {},
        outcome: { code: "instructionContextResetRequired" },
      },
    ],
  });
  assert.deepEqual(
    a.rows.map((r) => r.gate?.kind),
    ["editing", "reviewRequired", "contextReset"],
  );
  assert.equal(a.rows[0].attachments, 1);
  assert.equal(a.rows[1].editedAt, 7);
  assert.deepEqual(a.rejected, [{ id: "k1", issuedAt: 3, message: "Needs a fresh session" }]);
});
test("the queue reads through the bridge and says Use Mast for changes", async () => {
  const seen: unknown[] = [];
  const q = queueFromBridge({ watchQueue: (_c, cb) => (setTimeout(() => cb({ chatId: "c", items: [], rejectedSends: [] }), 0), () => {}) });
  q.watch("c", (s) => seen.push(s));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 1);
  assert.equal(q.canWrite, false);
  await assert.rejects(q.remove("c", "m"), /Use Mast/);
});

test("remove and send now pass the bridge's two-step answers through; an unapplied move says the queue changed", async () => {
  let n = 0;
  const q = queueFromBridge({
    watchQueue: () => () => {},
    moveQueuedMessage: async () => ({ status: "done", applied: false }),
    removeQueuedMessage: async () => ({ status: ++n === 1 ? "confirmationRequired" : "done", applied: true }),
    sendQueuedMessageNow: async () => ({ status: "confirmationRequired" }),
    steerQueuedMessageNow: async () => ({ status: "done", applied: true }),
  });
  assert.equal(q.canWrite, true);
  assert.equal(q.canEdit, false);
  assert.deepEqual(await q.remove("c", "m"), { status: "confirmationRequired" });
  assert.deepEqual(await q.remove("c", "m"), { status: "done" });
  assert.deepEqual(await q.sendNow("c", "m"), { status: "confirmationRequired" });
  await assert.rejects(q.move("c", "m", 0), /queue changed/);
  await q.steer("c", "m");
  await assert.rejects(q.beginEdit("c", "m"), /Use Mast/);
});
