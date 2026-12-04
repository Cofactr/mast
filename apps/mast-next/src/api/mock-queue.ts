import type { QueueState, QueueApi, QueuedMessage, RejectedSend } from "./queue";

interface Deps {
  /** Put a message in the chat's transcript, as the agent receiving it. */
  deliver(chatId: string, text: string): void;
  /** Stop the chat's running turn. */
  stop(chatId: string): void;
}
const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const LEASE_MS = 30_000;

/**
 * The mock queue. A row waits until the turn ends (`window.__mockTurnEnd(chatId)`, or after 20 seconds on its own). An edit holds a lease;
 * `window.__mockExpireLease(chatId)` runs it out, to test the review path. A row whose text starts "fail" refuses to be edited to anything.
 */
export function createMockQueue(deps: Deps) {
  const rows = new Map<string, QueuedMessage[]>();
  const rejected = new Map<string, RejectedSend[]>();
  const watchers = new Map<string, Set<(r: QueueState) => void>>();
  const state = (c: string): QueueState => ({ rows: structuredClone(get(c)), rejected: rejected.get(c) ?? [] });
  const get = (c: string) => rows.get(c) ?? [];
  const set = (c: string, next: QueuedMessage[]) => {
    rows.set(c, next);
    watchers.get(c)?.forEach((f) => f(state(c)));
  };
  const find = (c: string, id: string) => {
    const r = get(c).find((x) => x.id === id);
    if (!r) throw new Error("That message is no longer in the queue.");
    return r;
  };
  const patch = (c: string, id: string, p: Partial<QueuedMessage>) =>
    set(
      c,
      get(c).map((x) => (x.id === id ? { ...x, ...p } : x)),
    );
  /** The head goes to the agent when the turn ends, unless an edit holds it or it needs review: then it waits. */
  const turnEnd = (c: string) => {
    const head = get(c).find((r) => !r.gate);
    if (!head) return;
    set(
      c,
      get(c).filter((r) => r.id !== head.id),
    );
    deps.deliver(c, head.text);
  };
  const asked = new Map<string, number>();
  if (typeof window !== "undefined") {
    const w = window as unknown as Record<string, unknown>;
    w.__mockTurnEnd = turnEnd;
    w.__mockReject = (c: string) => {
      rejected.set(c, [
        ...(rejected.get(c) ?? []),
        { id: `rj${++n}`, issuedAt: Date.now(), message: "This message needs a fresh session. Use Mast to confirm." },
      ]);
      set(c, get(c));
    };
    w.__mockExpireLease = (c: string) =>
      set(
        c,
        get(c).map((r) => (r.gate?.kind === "editing" ? { ...r, gate: { kind: "reviewRequired" as const } } : r)),
      );
  }
  const api: QueueApi = {
    watch: (chatId, cb) => {
      const s = watchers.get(chatId) ?? new Set();
      s.add(cb);
      watchers.set(chatId, s);
      setTimeout(() => cb(state(chatId)), 0);
      return () => void s.delete(cb);
    },
    beginEdit: async (chatId, id) => {
      await wait();
      const r = find(chatId, id);
      if (r.gate?.kind === "editing") throw new Error("Someone is already editing this message.");
      const leaseId = `lease-${++n}`;
      patch(chatId, id, { gate: { kind: "editing", leaseId, expiresAtMs: Date.now() + LEASE_MS } });
      return { leaseId, text: r.text };
    },
    finishEdit: async (chatId, id, leaseId, text) => {
      await wait();
      const r = find(chatId, id);
      if (r.gate?.kind !== "editing" || r.gate.leaseId !== leaseId) throw new Error("This edit ran out. Review the message again.");
      if (/^fail/i.test(text)) throw new Error("Mast could not save that edit. Try again.");
      if (!text.trim())
        return set(
          chatId,
          get(chatId).filter((x) => x.id !== id),
        );
      patch(chatId, id, { text: text.trim(), editedAt: Date.now(), gate: null });
    },
    cancelEdit: async (chatId, id, leaseId) => {
      await wait(60);
      const r = get(chatId).find((x) => x.id === id);
      if (r?.gate?.kind === "editing" && r.gate.leaseId === leaseId) patch(chatId, id, { gate: null });
    },
    move: async (chatId, id, toIndex) => {
      await wait(60);
      const r = find(chatId, id);
      const rest = get(chatId).filter((x) => x.id !== id);
      rest.splice(Math.max(0, Math.min(rest.length, toIndex)), 0, r);
      set(chatId, rest);
    },
    remove: async (chatId, id) => {
      await wait(60);
      find(chatId, id);
      const key = `rm:${chatId}:${id}`;
      const first = asked.get(key);
      if (first === undefined || Date.now() - first > 5000) {
        asked.set(key, Date.now());
        return { status: "confirmationRequired" };
      }
      asked.delete(key);
      set(
        chatId,
        get(chatId).filter((x) => x.id !== id),
      );
      return { status: "done" };
    },
    sendNow: async (chatId, id) => {
      await wait();
      const r = find(chatId, id);
      const key = `${chatId}:${id}`;
      const first = asked.get(key);
      if (first === undefined || Date.now() - first > 5000) {
        asked.set(key, Date.now());
        return { status: "confirmationRequired" };
      }
      asked.delete(key);
      deps.stop(chatId);
      set(
        chatId,
        get(chatId).filter((x) => x.id !== id),
      );
      deps.deliver(chatId, r.text);
      return { status: "sent" };
    },
    steer: async (chatId, id) => {
      await wait();
      const r = find(chatId, id);
      set(
        chatId,
        get(chatId).filter((x) => x.id !== id),
      );
      deps.deliver(chatId, r.text);
    },
  };
  return {
    api,
    enqueue: (chatId: string, text: string, attachments = 0) => {
      const row: QueuedMessage = {
        id: `q${++n}`,
        text,
        attachments,
        holdForTurnEnd: false,
        issuedAt: Date.now(),
        editedAt: null,
        gate: null,
      };
      set(chatId, [...get(chatId), row]);
      // a real turn ends on its own: the mock's does after a while
      setTimeout(() => turnEnd(chatId), 20_000);
      return row.id;
    },
  };
}
