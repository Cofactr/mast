import type { QueueApi, QueuedMessage } from "./queue.ts";
import type { QueueSnapshot } from "./contract.ts";

/** The bridge's queue read. The mutations come later; until then the views list the queue and say "Use Mast". */
export interface QueueReads {
  watchQueue(chatId: string, callback: (queue: QueueSnapshot) => void): () => void;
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
export function queueFromBridge(reads: QueueReads): QueueApi {
  return {
    canWrite: false,
    watch: (chatId, cb) => reads.watchQueue(chatId, (q) => cb(adaptQueue(q))),
    beginEdit: notYet,
    finishEdit: notYet,
    cancelEdit: notYet,
    move: notYet,
    remove: notYet,
    sendNow: notYet,
    steer: notYet,
  };
}
