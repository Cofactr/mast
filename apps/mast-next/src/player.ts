import { useSyncExternalStore } from "react";
import { CHAPTERS, type Chapter, type Step } from "./scenarios";
import { applyResolve, resolveHooks, store } from "./world";
import { bus } from "./ctrl";

export type Mode = "idle" | "paused" | "playing" | "gate" | "done";
export interface PState {
  chapter: string | null;
  i: number;
  total: number;
  mode: Mode;
  caption: string;
  speed: number;
  auto: boolean;
}
let ps: PState = {
  chapter: null,
  i: 0,
  total: 0,
  mode: "idle",
  caption: "",
  speed: Number(new URLSearchParams(location.search).get("showspeed")) || 1,
  auto: true,
};
const subs = new Set<() => void>();
const set = (p: Partial<PState>) => {
  ps = { ...ps, ...p };
  subs.forEach((f) => f());
};
export const usePlayer = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => ps,
  );

let timer: ReturnType<typeof setTimeout> | null = null;
let ch: Chapter | null = null;
let idx = 0;
let waitAsk: string | null = null;
let cur: Step | null = null;
const clear = () => {
  if (timer) clearTimeout(timer);
  timer = null;
};
const later = (ms: number, f: () => void) => {
  clear();
  timer = setTimeout(f, ms / ps.speed);
};

function next() {
  if (!ch) return;
  if (idx >= ch.steps.length) {
    set({ mode: "done", i: ch.steps.length });
    return;
  }
  const s = ch.steps[idx++];
  cur = s;
  if (s.tab) bus.open(s.tab, { quiet: true });
  if (s.do) store.mutate(s.do);
  set({ i: idx, caption: s.cap });
  if (s.gate) {
    waitAsk = s.gate.ask(store.get());
    if (!ps.auto) set({ mode: "gate" });
    else if (ps.mode === "playing") later(s.ms ?? 2600, () => choose(s.gate!.auto));
  } else {
    waitAsk = null;
    if (ps.mode === "playing") later(s.ms ?? 2600, next);
  }
}
function afterChoice(key: string) {
  const g = cur?.gate;
  waitAsk = null;
  if (!g || !ch) return;
  if (g.on) store.mutate((w) => g.on!(w, key));
  const to = g.next?.[key];
  if (to) {
    const j = ch.steps.findIndex((s) => s.label === to);
    if (j >= 0) idx = j;
  }
  if (!ps.auto) set({ mode: "playing" });
  if (ps.mode === "playing") later(700, next);
}
/** Resolve an ask: a person clicking, a rule, or the showcase pressing the button for you. */
export function resolveAsk(id: string, key: string, by = "you") {
  store.mutate((w) => applyResolve(w, id, key, by));
  resolveHooks.forEach((h) => h(id, key, by));
  if (waitAsk === id) afterChoice(key);
}
function choose(key: string) {
  if (waitAsk) resolveAsk(waitAsk, key, "you");
}

export const player = {
  load(id: string, o: { auto?: boolean; play?: boolean } = {}) {
    clear();
    ch = CHAPTERS.find((c) => c.id === id) ?? null;
    if (!ch) return;
    idx = 0;
    waitAsk = null;
    cur = null;
    store.reset(ch.setup);
    bus.open(ch.tab, { quiet: true });
    set({ chapter: id, i: 0, total: ch.steps.length, mode: "paused", caption: ch.intro, auto: o.auto ?? true });
    if (o.play) player.play();
  },
  play() {
    if (!ch) return;
    if (ps.mode === "done") player.load(ch.id, { auto: ps.auto });
    set({ mode: "playing" });
    if (waitAsk) {
      if (ps.auto) later(cur?.ms ?? 2600, () => choose(cur!.gate!.auto));
      else set({ mode: "gate" });
    } else next();
  },
  pause() {
    clear();
    set({ mode: waitAsk && !ps.auto ? "gate" : "paused" });
  },
  step() {
    if (!ch || ps.mode === "done") return;
    clear();
    if (ps.mode === "playing") set({ mode: "paused" });
    if (waitAsk) choose(cur!.gate!.auto);
    else next();
  },
  /** Jump to step n (used when switching concepts): steps silently until n steps have been shown. */
  stepTo(n: number) {
    for (let k = 0; k < n * 3 && ps.i < n && ps.mode !== "done"; k++) player.step();
  },
  setSpeed(n: number) {
    set({ speed: n });
  },
  stop() {
    clear();
    ch = null;
    waitAsk = null;
    set({ chapter: null, mode: "idle", i: 0, caption: "" });
  },
  /** Free mode: replay a chapter where you answer the gates yourself. */
  live(id: string) {
    player.load(id, { auto: false, play: true });
  },
};
if (typeof window !== "undefined") {
  (window as unknown as { __show: typeof player }).__show = player;
  (window as unknown as { __showState: () => PState }).__showState = () => ps;
}
