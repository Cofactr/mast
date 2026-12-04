import { useSyncExternalStore } from "react";
import type { Snapshot, Vitals } from "./contract";
import type { MastApi } from "./types";

/** The API in use, for views that open their own streams. */
export const transport: { api: MastApi | null } = { api: null };

/** The last snapshot and vitals the bridge served, for the views that read them directly. */
interface Bridge {
  snapshot: Snapshot;
  vitals: Vitals;
  hasWorkflows: boolean;
}
const empty: Bridge = {
  snapshot: {
    connection: "reconnecting",
    ready: false,
    readOnly: true,
    loading: [],
    recent: [],
    spaces: [],
    projects: [],
    items: [],
    decisions: [],
    chats: [],
    accounts: [],
  },
  vitals: {
    working: 0,
    waiting: 0,
    idle: 0,
    cpuPercent: null,
    memoryUsedBytes: null,
    memoryTotalBytes: null,
    diskFreeBytes: null,
    accounts: [],
  },
  hasWorkflows: false,
};
let state = empty;
const subs = new Set<() => void>();
export const bridge = {
  get: () => state,
  set(next: Bridge) {
    state = next;
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};
export const useBridge = () => useSyncExternalStore(bridge.subscribe, bridge.get);

/** Decisions this window resolved, so they sit in Done after the snapshot drops them. */
import type { Ask } from "../world";
export const resolvedLocal: { asks: Ask[]; links: Record<string, string> } = { asks: [], links: {} };
