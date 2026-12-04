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
