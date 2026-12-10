import { useSyncExternalStore } from "react";

/** Persisted choices for Mast Next: the Layers menu and the inbox flow setting. */
export interface Layers {
  agentCards: boolean;
  verbPills: boolean;
  eventTail: boolean;
  cardStyle: boolean;
}
export interface Settings {
  questions: "panel" | "tab";
  panelOpen: boolean;
}
export const LAYER_INFO: { key: keyof Layers; name: string; hint: string; testid: string }[] = [
  {
    key: "agentCards",
    name: "Agent cards",
    hint: "Agent activity",
    testid: "layer-agent-cards",
  },
  {
    key: "verbPills",
    name: "Activity pills",
    hint: "Activity labels",
    testid: "layer-verb-pills",
  },
  {
    key: "eventTail",
    name: "Recent events",
    hint: "Recent events",
    testid: "layer-event-tail",
  },
  {
    key: "cardStyle",
    name: "Detailed cards",
    hint: "Detailed cards",
    testid: "layer-card-style",
  },
];
const DEF_LAYERS: Layers = { agentCards: true, verbPills: true, eventTail: false, cardStyle: true };
const DEF_SET: Settings = { questions: "panel", panelOpen: true };
function persisted<T extends object>(key: string, def: T) {
  let v: T = (() => {
    try {
      return { ...def, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
    } catch {
      return def;
    }
  })();
  const subs = new Set<() => void>();
  return {
    get: () => v,
    reset: () => {
      v = def;
      subs.forEach((f) => f());
    },
    set(p: Partial<T>) {
      v = { ...v, ...p };
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {
        /* ignore */
      }
      subs.forEach((f) => f());
    },
    use: () =>
      useSyncExternalStore(
        (f) => {
          subs.add(f);
          return () => {
            subs.delete(f);
          };
        },
        () => v,
      ),
  };
}
export const layers = persisted<Layers>("mast-next-layers", DEF_LAYERS);
export const settings = persisted<Settings>("mast-next-settings", DEF_SET);
