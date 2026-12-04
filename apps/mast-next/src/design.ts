import { useSyncExternalStore } from "react";
/** Design variants: the same live showcase data in different styles. Persisted in local storage. */
export interface Design {
  now: "board" | "list" | "timeline";
  cards: "metric" | "rows";
  activity: "pills" | "line";
}
export const DEFAULT_DESIGN: Design = { now: "board", cards: "metric", activity: "pills" };
const KEY = "mast-proto-design";
let d: Design = (() => {
  try {
    return { ...DEFAULT_DESIGN, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULT_DESIGN;
  }
})();
{
  const q = new URLSearchParams(location.search).get("design");
  if (q) {
    const [n, c, a] = q.split(",");
    d = { now: (n as Design["now"]) || d.now, cards: (c as Design["cards"]) || d.cards, activity: (a as Design["activity"]) || d.activity };
  }
}
const subs = new Set<() => void>();
export const design = {
  get: () => d,
  set(p: Partial<Design>) {
    d = { ...d, ...p };
    try {
      localStorage.setItem(KEY, JSON.stringify(d));
    } catch {
      /* ignore */
    }
    subs.forEach((f) => f());
  },
};
export const useDesign = () =>
  useSyncExternalStore((f) => {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  }, design.get);
