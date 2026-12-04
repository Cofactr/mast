import { useSyncExternalStore } from "react";
import { SCENARIOS, type ScenarioId } from "./types";
import { usePlayer } from "../player";
/** Tiny URL router: ?concept=<id>&scenario=<morning|ship>&step=<n>&play=1 (no reloads, so the player state survives). */
const subs = new Set<() => void>();
const read = () => location.search;
export const useSearch = () =>
  useSyncExternalStore((f) => {
    subs.add(f);
    window.addEventListener("popstate", f);
    return () => {
      subs.delete(f);
      window.removeEventListener("popstate", f);
    };
  }, read);
export function go(params: Record<string, string | null>, replace = false) {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(params)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  const url = `${location.pathname}?${q.toString()}`;
  (replace ? history.replaceState : history.pushState).call(history, null, "", url);
  subs.forEach((f) => f());
}
export const toPicker = () => {
  const q = new URLSearchParams(location.search);
  ["concept", "scenario", "step", "play"].forEach((k) => q.delete(k));
  history.pushState(null, "", `${location.pathname}${q.toString() ? "?" + q : ""}`);
  subs.forEach((f) => f());
};
/** The moment to carry across concepts: current scenario and step, read from the shared player (or the URL if a concept doesn't use it). */
export function useMoment(): { scenario: ScenarioId | null; step: number } {
  const p = usePlayer();
  const q = new URLSearchParams(useSearch());
  const sc = SCENARIOS.find((s) => s.chapter === p.chapter)?.id ?? (q.get("scenario") as ScenarioId | null);
  return { scenario: sc, step: p.chapter ? p.i : Number(q.get("step") ?? 0) };
}
export function currentMoment(): { scenario: ScenarioId | null; step: number } {
  const q = new URLSearchParams(location.search);
  let sc: ScenarioId | null = null;
  let step = 0;
  // read lazily from the player through its global handle to avoid a hook outside React
  const w = window as unknown as { __showState?: () => { chapter: string | null; i: number } };
  const st = w.__showState?.();
  if (st?.chapter) {
    sc = SCENARIOS.find((s) => s.chapter === st.chapter)?.id ?? null;
    step = st.i;
  } else {
    sc = q.get("scenario") as ScenarioId | null;
    step = Number(q.get("step") ?? 0);
  }
  return { scenario: sc, step };
}
