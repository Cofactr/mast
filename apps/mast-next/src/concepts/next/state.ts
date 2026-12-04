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
    hint: "A small card next to each working step on the map: what the agent is doing, how far along it is, and what it may do.",
    testid: "layer-agent-cards",
  },
  {
    key: "verbPills",
    name: "Activity pills",
    hint: "A pill with animated dots and a short verb (“Reading”, “Editing”) on steps and agents that are working. Off: a plain line of text.",
    testid: "layer-verb-pills",
  },
  {
    key: "eventTail",
    name: "Recent events",
    hint: "A strip along the bottom with the latest events: approvals raised, workers finished, decisions made.",
    testid: "layer-event-tail",
  },
  {
    key: "cardStyle",
    name: "Detailed cards",
    hint: "Big-number cards for metrics and step-by-step cards for jobs, in sheets and the inbox. Off: one line per item.",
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
