import type { QueueApi, QueuedMessage } from "./queue.ts";
import type { QueueSnapshot } from "./generated/bridge/commands";

/** The bridge's queue read. Changing the queue is not on the bridge yet: the panel lists it and says so. */
export interface QueueReads {
  watchQueue(chatId: string, callback: (queue: QueueSnapshot) => void): () => void;
}
const NOT_YET = "Not available in Mast Next yet.";
const notYet = () => Promise.reject(new Error(NOT_YET));
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The model gives a row's delivery gate and a refused send as open-ended values; read what is there, nothing more. */
export function adaptQueue(q: QueueSnapshot) {
  const rows: QueuedMessage[] = q.items.map((m) => {
    const g = obj(m.deliveryGate);
    return {
      id: m.id,
      text: m.text,
      attachments: m.attachments?.length ?? 0,
      holdForTurnEnd: !!m.holdForTurnEnd,
      issuedAt: m.issuedAt,
      editedAt: m.editedAt ?? null,
      gate: !g
        ? null
        : g.kind === "editing"
          ? { kind: "editing", leaseId: String(g.leaseId ?? ""), expiresAtMs: Number(g.expiresAtMs ?? 0) }
          : g.kind === "reviewRequired"
            ? { kind: "reviewRequired" }
            : { kind: "contextReset" },
    };
  });
  const rejected = (q.rejectedSends ?? []).flatMap((r, i) => {
    const o = obj(r);
    return o
      ? [
          {
            id: String(o.commandId || o.messageId || `rejected-${i}`),
            issuedAt: Number(o.issuedAt ?? 0),
            message: String(o.message ?? "This message was not sent."),
          },
        ]
      : [];
  });
  return { rows, rejected };
}
export function queueFromBridge(reads: QueueReads): QueueApi {
  return {
    canWrite: false,
    canEdit: false,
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
