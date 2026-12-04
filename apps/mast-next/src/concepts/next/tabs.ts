import { useSyncExternalStore } from "react";

/** The tab model of Mast Next. Map and Inbox are always there. Everything else opens on demand: a chat (any agent or orchestrator), a project, a workflow file.
 *  Pinned tabs sit after Map and Inbox, cannot be closed until unpinned, and persist across reloads. */
export interface TabEntry {
  id: string;
  pinned: boolean;
}
export const FIXED = ["map", "inbox"] as const;
/** The walkthrough's first load: Mast Dev, the Depot dashboard coordinator and the Depot dashboard project, all pinned. The real store starts with none. */
export const WALKTHROUGH_SEED: TabEntry[] = [
  { id: "chat:a-coord", pinned: true },
  { id: "chat:orch-depot", pinned: true },
  { id: "project:depot", pinned: true },
];
const KEY = "mast-next-tabs";
const read = (): TabEntry[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as TabEntry[] | null;
    if (Array.isArray(v)) return v.filter((t) => t && typeof t.id === "string");
  } catch {
    /* ignore */
  }
  return [];
};
let st = { list: typeof localStorage === "undefined" ? [] : read(), active: "map" };
let seed: TabEntry[] = [];
const subs = new Set<() => void>();
const set = (p: Partial<typeof st>) => {
  st = { ...st, ...p };
  try {
    localStorage.setItem(KEY, JSON.stringify(st.list.filter((t) => t.pinned)));
  } catch {
    /* ignore */
  }
  subs.forEach((f) => f());
};
export const useTabs = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => st,
  );
export const isPreview = (id: string) => id.startsWith("evidence:");
export const isFixed = (id: string) => (FIXED as readonly string[]).includes(id);
/** Display order: pinned first (in the order they were pinned), then the rest in the order they were opened. */
export const orderOf = (list: TabEntry[]) => [...list.filter((t) => t.pinned), ...list.filter((t) => !t.pinned)];
export const tabs = {
  get: () => st,
  /** Open a tab (if it is not open yet) and switch to it. */
  open(id: string) {
    if (isFixed(id)) return set({ active: id });
    if (isPreview(id) && !st.list.some((t) => t.id === id)) {
      // evidence shares one replaceable preview tab; pin it to keep it
      const i = st.list.findIndex((t) => isPreview(t.id) && !t.pinned);
      if (i >= 0) return set({ list: st.list.map((t, k) => (k === i ? { id, pinned: false } : t)), active: id });
    }
    set({ list: st.list.some((t) => t.id === id) ? st.list : [...st.list, { id, pinned: false }], active: id });
  },
  /** Point the preview tab at another piece of evidence, if one is open, keeping the active tab as it is. */
  movePreview(id: string) {
    const i = st.list.findIndex((t) => isPreview(t.id) && !t.pinned);
    if (i < 0 || st.list[i].id === id || st.list.some((t) => t.id === id)) return;
    const old = st.list[i].id;
    set({ list: st.list.map((t, k) => (k === i ? { id, pinned: false } : t)), active: st.active === old ? id : st.active });
  },
  activate(id: string) {
    set({ active: id });
  },
  close(id: string) {
    const t = st.list.find((x) => x.id === id);
    if (!t || t.pinned) return false;
    set({ list: st.list.filter((x) => x.id !== id), active: st.active === id ? "map" : st.active });
    return true;
  },
  pin(id: string) {
    set({
      list: st.list.some((t) => t.id === id)
        ? st.list.map((t) => (t.id === id ? { ...t, pinned: true } : t))
        : [...st.list, { id, pinned: true }],
    });
  },
  unpin(id: string) {
    set({ list: st.list.map((t) => (t.id === id ? { ...t, pinned: false } : t)) });
  },
  toggle(id: string) {
    const t = st.list.find((x) => x.id === id);
    if (t?.pinned) tabs.unpin(id);
    else tabs.pin(id);
  },
  reset() {
    set({ list: structuredClone(seed), active: "map" });
  },
};
/** Start the walkthrough with its pinned tabs, unless tabs were saved before. */
export function seedWalkthrough() {
  seed = WALKTHROUGH_SEED;
  if (typeof localStorage !== "undefined" && localStorage.getItem(KEY) === null) st = { ...st, list: structuredClone(seed) };
}
