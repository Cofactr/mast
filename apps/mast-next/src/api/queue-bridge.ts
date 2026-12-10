import type { QueueApi, QueuedMessage } from "./queue.ts";
import type { QueueMutation, QueueSnapshot, QueueEdit, QueueEditResult } from "./generated/bridge/commands";

/** The bridge's queue read. Changing the queue is not on the bridge yet: the panel lists it and says so. */
export interface QueueReads {
  watchQueue(chatId: string, callback: (queue: QueueSnapshot) => void): () => void;
  /** Move, remove, send now or steer a queued message. Remove and send now answer confirmationRequired first. */
  editQueue?(input: QueueEdit): Promise<QueueEditResult | { status: "confirmationRequired" }>;
  mutateQueue?(input: QueueMutation): Promise<{ status: "done" | "confirmationRequired"; applied?: boolean }>;
}
const NOT_YET = "Not available in Mast Next yet.";
const notYet = () => Promise.reject(new Error(NOT_YET));
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;
/** The model gives a row's delivery gate and a refused send as open-ended values; read what is there, nothing more. */
export function adaptQueue(q: QueueSnapshot) {
  const rows: QueuedMessage[] = q.items.map((m) => {
    const g = obj(m.deliveryGate);
    return {
      id: m.id,
      text: m.text,
      attachments: m.attachments?.length ?? 0,
      attachmentPaths: m.attachments ?? [],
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
  const ops = new Map<string, string>();
  /** One operation id per change until it is done: a confirmation or a retry sends the same id. */
  const mutate = async (chatId: string, id: string, action: QueueMutation["action"], toIndex: number | null = null) => {
    if (!reads.mutateQueue) return notYet();
    const key = `${chatId}\n${id}\n${action}\n${toIndex}`;
    const operationId = ops.get(key) ?? newId();
    ops.set(key, operationId);
    const r = await reads.mutateQueue({ chatId, id, action, toIndex, operationId });
    if (r.status === "done") {
      ops.delete(key);
      // the queue moved on under the change: say so rather than pretend it applied
      if (r.applied === false) throw new Error("The queue changed. Look again and retry.");
    }
    return r;
  };
  return {
    canWrite: !!reads.mutateQueue,
    canEdit: !!reads.editQueue,
    watch: (chatId, cb) => reads.watchQueue(chatId, (q) => cb(adaptQueue(q))),
    beginEdit: async (chatId, id) => {
      if (!reads.editQueue) return notYet();
      const r = await reads.editQueue({ chatId, id, action: "begin", editorInstanceId: newId(), leaseId: null, text: null, operationId: newId() });
      if (!("outcome" in r) || r.outcome !== "acquired" || !r.leaseId) throw new Error(r.status === "done" && "outcome" in r && r.outcome === "missing" ? "Already sent. Your draft is kept." : "This message cannot be edited now.");
      return { leaseId: r.leaseId, text: r.text ?? "" };
    },
    renewEdit: async (chatId, id, leaseId) => {
      if (!reads.editQueue) return notYet();
      const r = await reads.editQueue({ chatId, id, action: "renew", editorInstanceId: null, leaseId, text: null, operationId: newId() });
      if (!("outcome" in r) || r.outcome !== "renewed") throw new Error("The edit expired. Your draft is kept.");
    },
    finishEdit: async (chatId, id, leaseId, text, retainedAttachments, addedAttachments) => {
      if (!reads.editQueue) return notYet();
      const r = await reads.editQueue({ chatId, id, action: "commit", editorInstanceId: null, leaseId, text, retainedAttachments, addedAttachments, operationId: newId() });
      if (!("outcome" in r) || r.outcome !== "committed") throw new Error("Already sent or the edit expired. Your draft is kept.");
    },
    cancelEdit: async (chatId, id, leaseId) => {
      if (!reads.editQueue) return notYet();
      await reads.editQueue({ chatId, id, action: "cancel", editorInstanceId: null, leaseId, text: null, operationId: newId() });
    },
    move: async (c, id, to) => void (await mutate(c, id, "move", to)),
    remove: async (c, id) => {
      const r = await mutate(c, id, "remove");
      return { status: (r?.status ?? "done") as "done" | "confirmationRequired" };
    },
    sendNow: async (c, id) => {
      const r = await mutate(c, id, "sendNow");
      return { status: r?.status === "done" ? "sent" : "confirmationRequired" };
    },
    steer: async (c, id) => void (await mutate(c, id, "steerNow")),
  };
}
