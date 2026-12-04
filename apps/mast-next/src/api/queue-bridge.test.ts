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
