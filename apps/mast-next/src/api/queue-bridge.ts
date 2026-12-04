import type { QueueApi, QueuedMessage } from "./queue.ts";
import type { QueueActionResult, QueueSnapshot } from "./contract.ts";

/** The bridge's queue read. The mutations come later; until then the views list the queue and say "Use Mast". */
export interface QueueReads {
  watchQueue(chatId: string, callback: (queue: QueueSnapshot) => void): () => void;
  moveQueuedMessage?(chatId: string, id: string, toIndex: number): Promise<QueueActionResult>;
  removeQueuedMessage?(chatId: string, id: string): Promise<QueueActionResult>;
  sendQueuedMessageNow?(chatId: string, id: string): Promise<QueueActionResult>;
  steerQueuedMessageNow?(chatId: string, id: string): Promise<QueueActionResult>;
}
const notYet = () => Promise.reject(new Error("Mast can’t do that from here yet. Use Mast."));

export function adaptQueue(q: QueueSnapshot) {
  const rows: QueuedMessage[] = q.items.map((m) => ({
    id: m.id,
    text: m.text,
    attachments: m.attachments?.length ?? 0,
    holdForTurnEnd: !!m.holdForTurnEnd,
    issuedAt: m.issuedAt,
    editedAt: m.editedAt ?? null,
    gate: !m.deliveryGate
      ? null
      : m.deliveryGate.kind === "editing"
        ? { kind: "editing", leaseId: m.deliveryGate.leaseId, expiresAtMs: m.deliveryGate.expiresAtMs }
        : m.deliveryGate.kind === "reviewRequired"
          ? { kind: "reviewRequired" }
          : { kind: "contextReset" },
  }));
  return { rows, rejected: q.rejectedSends.map((r) => ({ id: r.commandId || r.messageId, issuedAt: r.issuedAt, message: r.message })) };
}
/** A change Mast did not apply because the queue moved on under it. */
const applied = (r: QueueActionResult) => {
  if (r.applied === false) throw new Error("The queue changed. Look again and retry.");
};
export function queueFromBridge(reads: QueueReads): QueueApi {
  const can = !!(reads.moveQueuedMessage && reads.removeQueuedMessage && reads.sendQueuedMessageNow && reads.steerQueuedMessageNow);
  return {
    canWrite: can,
    // the edit lease is not on the bridge yet
    canEdit: false,
    watch: (chatId, cb) => reads.watchQueue(chatId, (q) => cb(adaptQueue(q))),
    beginEdit: notYet,
    finishEdit: notYet,
    cancelEdit: notYet,
    move: async (c, id, to) => (reads.moveQueuedMessage ? applied(await reads.moveQueuedMessage(c, id, to)) : notYet()),
    remove: async (c, id) => {
      if (!reads.removeQueuedMessage) return notYet();
      const r = await reads.removeQueuedMessage(c, id);
      if (r.status === "done") applied(r);
      return { status: r.status };
    },
    sendNow: async (c, id) => {
      if (!reads.sendQueuedMessageNow) return notYet();
      const r = await reads.sendQueuedMessageNow(c, id);
      if (r.status === "done") applied(r);
      return { status: r.status === "done" ? "sent" : "confirmationRequired" };
    },
    steer: async (c, id) => (reads.steerQueuedMessageNow ? applied(await reads.steerQueuedMessageNow(c, id)) : notYet()),
  };
}
