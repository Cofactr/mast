import type { Snapshot, SnapshotDelta, SnapshotMessage, PatchMessage } from "./contract";

/** What the update stream sends: the legacy full snapshot, or the sequenced messages of patch mode. */
export type StreamMessage = SnapshotDelta | SnapshotMessage | PatchMessage;
export const isSequenced = (m: StreamMessage): m is SnapshotMessage | PatchMessage =>
  "type" in m && (m.type === "snapshot" || m.type === "patch");

const byId = <T extends { id: string }>(list: T[], upserts: T[], removes: string[]): T[] => {
  const gone = new Set(removes);
  const next = new Map(list.filter((x) => !gone.has(x.id)).map((x) => [x.id, x]));
  for (const u of upserts) next.set(u.id, u);
  return [...next.values()];
};
/** Counters for tests and diagnostics. */
export const streamStats = { snapshots: 0, patches: 0, gaps: 0, hydrateMs: [] as number[] };
if (typeof window !== "undefined") (window as unknown as { __mnStream: typeof streamStats }).__mnStream = streamStats;

/** Folds the update stream into one snapshot. A patch applies only when its seq is the previous one plus one; otherwise the caller re-subscribes for a full snapshot. */
export class SnapshotStream {
  private snapshot: Snapshot | null = null;
  private seq: number | null = null;
  /** Returns the new snapshot, or "gap" when the stream must be re-subscribed. */
  apply(msg: StreamMessage): Snapshot | "gap" {
    if (!isSequenced(msg)) {
      this.snapshot = msg.snapshot;
      this.seq = null;
      streamStats.snapshots++;
      return msg.snapshot;
    }
    if (msg.type === "snapshot") {
      this.snapshot = msg.snapshot;
      this.seq = msg.seq;
      streamStats.snapshots++;
      return msg.snapshot;
    }
    if (!this.snapshot || this.seq === null || msg.seq !== this.seq + 1) {
      streamStats.gaps++;
      this.snapshot = null;
      this.seq = null;
      return "gap";
    }
    const u = msg.upserts;
    const r = msg.removes;
    this.snapshot = {
      ...this.snapshot,
      ...msg.metadata,
      projects: byId(this.snapshot.projects, u.projects, r.projects),
      items: byId(this.snapshot.items, u.items, r.items),
      decisions: byId(this.snapshot.decisions, u.decisions, r.decisions),
      chats: byId(this.snapshot.chats, u.chats, r.chats),
      accounts: byId(this.snapshot.accounts, u.accounts, r.accounts),
      recent: byId(this.snapshot.recent, u.recent, r.recent).sort((a, b) => b.at - a.at),
    };
    this.seq = msg.seq;
    streamStats.patches++;
    return this.snapshot;
  }
}
