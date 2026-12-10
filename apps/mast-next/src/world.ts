import { useSyncExternalStore } from "react";
import type { Hue } from "./dots";

/* ---------- types ---------- */
export type Perm = "safe" | "auto" | "manual" | "bypass" | "plan";
export type AState = "working" | "waiting" | "needs" | "idle" | "error";
export interface Agent {
  id: string;
  name: string;
  hue: Hue;
  perm: Perm;
  state: AState;
  verb: string;
  sub?: string;
  model: string;
  win: 1 | 2;
  pips?: { done: number; total: number };
  detail?: string;
  trig?: string;
  tools: string[];
  used: string[];
  subs: { name: string; verb: string }[];
  conv: string[];
  started: string;
  calls: number;
  ask?: string;
  node?: string;
  syn?: boolean;
  /** Built from the bridge contract alone: no worker detail. */ bare?: boolean;
  /** Mast Next only: an older chat, not counted as idle in the status line. */ old?: boolean;
}
export interface AskOpt {
  key: string;
  label: string;
  danger?: boolean;
  primary?: boolean;
}
export interface Ask {
  proposedTickets?: import("./api/generated/ProposedTicket").ProposedTicket[];
  proposalTurnId?: string;
  proposalError?: string;
  planFeedbackPending?: boolean;
  reviewComments?: string[];
  /** Built from the bridge contract alone: no workflow step, no evidence content. */ bare?: boolean;
  /** When the request was raised, in milliseconds; only for requests from the bridge. */ createdAt?: number;
  /** Mast Next only: the project and item an ask belongs to, the workflow step and gate type it comes from, what its evidence shows, and the label for approving a batch. */ project?: string;
  ticket?: string;
  cat?: string;
  step?: string;
  inputs?: string[];
  batch?: string;
  round?: number;
  id: string;
  kind: "Question" | "Approval" | "Ready to merge";
  title: string;
  detail: string;
  owner: string;
  age: string;
  options: AskOpt[];
  rule?: string;
  destructive?: boolean;
  res?: { key: string; label: string; by: string };
}
export interface Metric {
  id: string;
  title: string;
  icon: string;
  hue: Hue;
  value: string;
  unit: string;
  delta?: { text: string; tone: "ok" | "err" | "gate" | "idle" };
  context: string;
  series: Record<string, number[]>;
  range: string;
  band?: [number, number];
  bandLabel?: string;
  guard?: number;
  fmt?: (n: number) => string;
  note?: string;
}
export type StepState = "pending" | "running" | "done" | "failed" | "stopped";
export interface DeckStep {
  id: string;
  title: string;
  icon: string;
  state: StepState;
  dur?: string;
  log?: string;
  hue?: Hue;
  pattern?: string;
  fill?: number;
}
export type NS = "pending" | "running" | "waiting" | "done" | "failed" | "auto" | "stopped";
export type Panel =
  | {
      k: "agent";
      id: string;
      node: string;
      title: string;
      verbs: string[];
      state: "working" | "done";
      summary?: string;
      pips?: { done: number; total: number };
      hue: Hue;
    }
  | { k: "gate"; id: string; node: string; ask: string; title: string; detail: string }
  | { k: "review"; id: string; node: string; round: number; state: "open" | "changes" | "approved"; title: string; comment?: string }
  | { k: "deck"; id: string; node: string; title: string; steps: DeckStep[]; note?: string; plain?: string; options?: string }
  | { k: "metrics"; id: string; node: string; metrics: string[] }
  | { k: "note"; id: string; node: string; title: string; text: string };
export interface Run {
  id: string;
  wf: string;
  title: string;
  state: "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
  ns: Record<string, NS>;
  cur: string | null;
  loops: Record<string, number>;
  panels: Panel[];
  started: string;
  elapsed: string;
}
export interface Banner {
  id: number;
  title: string;
  body: string;
  ask?: string;
}
export interface ChatMsg {
  id: string;
  who: "you" | "agent";
  text: string;
  ask?: string;
  rec?: string;
}
export interface Ev {
  id: string;
  t: string;
  kind: "release" | "worker" | "gate" | "disk" | "decision" | "run";
  text: string;
}
export interface World {
  events: Ev[];
  agents: Agent[];
  asks: Ask[];
  runs: Record<string, Run>;
  metrics: Record<string, Metric>;
  release: { id: string; title: string; steps: DeckStep[]; restart: "ready" | "pending" | "building" };
  decisions: { id: string; text: string; by: string }[];
  /** Mast Next only: state of projects started in the walkthrough, and rules added. */ proj?: Record<
    string,
    { started?: boolean; planned?: boolean }
  >;
  rules?: { id: string; text: string }[];
  spot: string | null;
  banner: Banner | null;
  chat: ChatMsg[];
  tick: number;
  syn: boolean;
}

/* ---------- fixtures ---------- */
const mkSeries = (base: number, amp: number, n: number, seed: number, trend = 0) =>
  Array.from(
    { length: n },
    (_, i) =>
      Math.round((base + trend * (i / (n - 1)) + Math.sin(i * 1.3 + seed) * amp + Math.cos(i * 0.7 + seed * 2) * amp * 0.5) * 100) / 100,
  );
const metrics = (): Record<string, Metric> => ({
  disk: {
    id: "disk",
    title: "Disk free",
    icon: "cube",
    hue: "clover",
    value: "139",
    unit: "GB",
    delta: { text: "62 GB", tone: "ok" },
    context: "The disk guard stops new jobs below 50 GB. Releasing old worktrees and build folders freed 62 GB since last night.",
    range: "Today",
    band: [100, 200],
    bandLabel: "target",
    guard: 50,
    series: {
      "1h": mkSeries(139, 0.4, 20, 1),
      Today: [77, 76, 74, 73, 96, 120, 133, 135, 137, 138, 139, 139, 139],
      "7d": [180, 165, 150, 140, 110, 90, 77, 139],
    },
  },
  tests: {
    id: "tests",
    title: "Tests pass rate",
    icon: "check",
    hue: "clover",
    value: "100",
    unit: "%",
    delta: { text: "0.1", tone: "ok" },
    context: "2860 of 2860 · mast-ui + engine",
    range: "Last 12 runs",
    band: [99.5, 100],
    bandLabel: "target",
    series: {
      "1h": [100, 100, 100],
      "Last 12 runs": [99.6, 99.7, 99.7, 99.9, 99.8, 99.9, 99.9, 100, 99.9, 100, 100, 100],
      "7d": [99.1, 99.4, 99.6, 99.8, 99.9, 100, 100],
    },
  },
  soak: {
    id: "soak",
    title: "Soak CPU",
    icon: "chart",
    hue: "cobalt",
    value: "12.1",
    unit: "%",
    delta: { text: "0.1 vs 12.2", tone: "ok" },
    context: "Release 123 · 20 min idle soak",
    range: "20 min",
    band: [11.6, 12.6],
    bandLabel: "baseline",
    series: { "20 min": mkSeries(12.1, 0.18, 24, 4), "1h": mkSeries(12.2, 0.25, 24, 7), "7d": [12.9, 12.6, 12.4, 12.3, 12.2, 12.2, 12.1] },
  },
  tokens: {
    id: "tokens",
    title: "Tokens today",
    icon: "spark",
    hue: "bromine",
    value: "1.8",
    unit: "M",
    delta: { text: "0.4 M", tone: "gate" },
    context: "Opus 38 % · Terra 51 % · Sonnet 11 %",
    range: "Today",
    series: {
      Today: [0.1, 0.2, 0.4, 0.5, 0.8, 1.0, 1.1, 1.4, 1.6, 1.8],
      "1h": [1.4, 1.5, 1.55, 1.6, 1.7, 1.8],
      "7d": [1.2, 2.4, 1.9, 2.8, 3.1, 1.6, 1.8],
    },
  },
});
const agent = (a: Partial<Agent> & Pick<Agent, "id" | "name" | "hue" | "perm" | "state" | "verb" | "model">): Agent => ({
  win: 1,
  tools: [],
  used: [],
  subs: [],
  conv: [],
  started: "just now",
  calls: 0,
  syn: true,
  ...a,
});
export const initialWorld = (): World => ({
  events: [
    { id: "e1", t: "14:01", kind: "release", text: "Release 123 installed. Restart Mast to pick it up." },
    { id: "e2", t: "13:48", kind: "worker", text: "card-polish finished a round (4 of 7 steps)" },
    { id: "e3", t: "13:40", kind: "gate", text: "Gate raised: Ready to merge: docs-sweep" },
    { id: "e4", t: "12:10", kind: "disk", text: "Disk freed: 77 → 139 GB" },
    { id: "e5", t: "09:32", kind: "run", text: "Benchmark stopped itself at 50 GB free (last night)" },
  ],
  syn: true,
  tick: 0,
  spot: null,
  banner: null,
  decisions: [],
  agents: [
    agent({
      id: "a-coord",
      name: "Mast Dev",
      hue: "cobalt",
      perm: "safe",
      state: "waiting",
      verb: "Waiting for 2 workers",
      sub: "coordinator · stays open",
      model: "Opus",
      trig: "trg-you",
      tools: ["t-mast", "t-github"],
      used: ["read", "bash"],
      subs: [
        { name: "card-polish", verb: "writing a file" },
        { name: "docs-sweep", verb: "ready to merge" },
      ],
      conv: ["Task board · coordinator"],
      started: "2 h ago",
      calls: 41,
    }),
    agent({
      id: "a-card",
      name: "card-polish",
      hue: "clover",
      perm: "auto",
      state: "working",
      verb: "Writing a file",
      sub: "delegated by Mast Dev · worktree",
      model: "Terra",
      pips: { done: 4, total: 7 },
      trig: "a-coord",
      tools: ["t-mast"],
      used: ["read", "grep", "edit", "write"],
      subs: [],
      conv: ["Branch of Mast Dev · worktree"],
      started: "12 min ago",
      calls: 27,
    }),
    agent({
      id: "a-proto",
      name: "app-proto",
      hue: "bromine",
      perm: "manual",
      state: "needs",
      verb: "Needs your answer",
      sub: "preview tabs: on or off?",
      model: "Sonnet",
      ask: "q-preview",
      trig: "trg-you",
      tools: ["t-playwright"],
      used: ["read", "edit"],
      conv: ["next-gen prototype"],
      started: "9 min ago",
      calls: 14,
    }),
    agent({
      id: "a-bench",
      name: "bench-runner",
      hue: "fir",
      perm: "auto",
      state: "working",
      verb: "Recording a scenario",
      sub: "nightly-bench",
      model: "Terra",
      pips: { done: 6, total: 10 },
      trig: "trg-nightly",
      tools: ["t-browser", "t-playwright"],
      used: ["bash", "read"],
      subs: [
        { name: "scroll-500", verb: "recording" },
        { name: "stream-2k", verb: "queued" },
      ],
      conv: ["Benchmark · tauri-app scroll and stream"],
      started: "41 min ago",
      calls: 63,
    }),
    agent({
      id: "a-docs",
      name: "docs-sweep",
      hue: "moss",
      perm: "plan",
      state: "needs",
      verb: "Ready to merge",
      sub: "branch docs-sweep · 22 min",
      model: "Sonnet",
      ask: "q-merge-docs",
      trig: "a-coord",
      tools: ["t-mast"],
      used: ["read", "write"],
      conv: ["Branch of Mast Dev"],
      started: "1 h ago",
      calls: 19,
    }),
    agent({
      id: "a-d5",
      name: "d5-shell",
      hue: "silicon",
      perm: "safe",
      state: "idle",
      verb: "Idle",
      sub: "1 conversation",
      model: "Opus",
      conv: ["D5 app shell"],
      started: "yesterday",
      calls: 0,
    }),
  ],
  asks: [
    {
      id: "q-preview",
      kind: "Question",
      title: "Preview tabs: on or off?",
      detail: "Single click in the sidebar opens a preview tab (italic) that the next click replaces. Double click pins it.",
      owner: "app-proto",
      age: "9 m",
      options: [
        { key: "on", label: "On", primary: true },
        { key: "off", label: "Off" },
        { key: "later", label: "Decide later" },
      ],
    },
    {
      id: "q-merge-docs",
      kind: "Ready to merge",
      title: "Ready to merge: docs-sweep",
      detail: "3 files · tests 2860/2860 · no conflicts with task-board-impl",
      owner: "docs-sweep",
      age: "22 m",
      options: [
        { key: "approve", label: "Merge", primary: true },
        { key: "diff", label: "Open diff" },
        { key: "hold", label: "Hold" },
      ],
    },
  ],
  runs: {
    "r-13": {
      id: "r-13",
      wf: "pipeline",
      title: "pipeline · run 13 · d6 display tools",
      state: "done",
      ns: { plan: "done", "approve-plan": "done", implement: "done", review: "done", release: "done", done: "done" },
      cur: null,
      loops: { review: 1 },
      started: "yesterday 19:40",
      elapsed: "52 m",
      panels: [
        {
          k: "deck",
          id: "p13",
          node: "release",
          title: "Release 122",
          steps: [
            { id: "build", title: "Build", icon: "cube", state: "done", dur: "3m 05s" },
            { id: "tests", title: "Tests 2851/2851", icon: "check", state: "done", dur: "6m 30s" },
            { id: "soak", title: "Soak CPU 12.2 %", icon: "chart", state: "done", dur: "20m" },
            { id: "install", title: "Install", icon: "file", state: "done", dur: "4s" },
          ],
        },
        { k: "note", id: "n13", node: "review", title: "Review", text: "Approved after one round of changes." },
      ],
    },
  },
  metrics: metrics(),
  release: {
    id: "rel123",
    title: "Release 123",
    restart: "ready",
    steps: [
      { id: "build", title: "Build", icon: "cube", state: "done", dur: "3m 12s" },
      { id: "tests", title: "Tests 2860/2860", icon: "check", state: "done", dur: "6m 41s" },
      { id: "soak", title: "Soak CPU 12.1 vs 12.2 %", icon: "chart", state: "done", dur: "20m" },
      { id: "install", title: "Install", icon: "file", state: "done", dur: "4s", log: "Installed Mast.app · restart to pick it up" },
    ],
  },
  chat: [],
});
export const ASK_PLAN: Ask = {
  id: "q-plan",
  kind: "Approval",
  title: "Approve plan: app-proto showcase",
  detail: 'Gate "approve-plan" in pipeline · run 14',
  owner: "pipeline",
  age: "now",
  options: [
    { key: "approve", label: "Approve", primary: true },
    { key: "reject", label: "Reject", danger: true },
  ],
};

/* ---------- store ---------- */
let state: World = initialWorld();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const store = {
  get: () => state,
  subscribe: (f: () => void) => {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
  mutate(fn: (w: World) => void) {
    const n = structuredClone(state);
    fn(n);
    diffEvents(state, n);
    state = n;
    emit();
  },
  reset(fn?: (w: World) => void) {
    const n = initialWorld();
    fn?.(n);

    state = n;
    emit();
  },
  /** Replace the whole world (used to go back a step in the Mast Next walkthrough). */
  restore(n: World) {
    state = structuredClone(n);
    emit();
  },
};
export const useWorld = () => useSyncExternalStore(store.subscribe, store.get);
if (typeof window !== "undefined") (window as unknown as { __world: typeof store }).__world = store;

let clock = 14 * 60 + 12;
function diffEvents(p: World, n: World) {
  const out: Ev[] = [];
  const add = (kind: Ev["kind"], text: string) => {
    clock += 1 + (out.length % 2);
    out.push({ id: `ev${clock}${out.length}`, t: `${Math.floor(clock / 60)}:${String(clock % 60).padStart(2, "0")}`, kind, text });
  };
  for (const a of n.asks) {
    const q = p.asks.find((x) => x.id === a.id);
    if (!q) add("gate", `Gate raised: ${a.title}`);
    else if (a.res && !q.res)
      add("decision", `${a.title}: ${a.res.label} (${a.res.by.startsWith("rule:") ? "rule " + a.res.by.slice(5) : "you"})`);
  }
  for (const a of n.agents) {
    const q = p.agents.find((x) => x.id === a.id);
    if (q && q.state !== "idle" && a.state === "idle" && a.verb !== "Idle") add("worker", `${a.name} finished: ${a.verb}`);
  }
  for (const r of Object.values(n.runs)) {
    const q = p.runs[r.id];
    if (q && q.state !== r.state && (r.state === "done" || r.state === "stopped"))
      add("run", r.state === "done" ? `Run finished: ${r.title}` : `Run stopped safely: ${r.title}`);
  }
  if (p.metrics.disk && n.metrics.disk.value !== p.metrics.disk.value) add("disk", `Disk free ${n.metrics.disk.value} GB`);
  if (p.release.restart !== n.release.restart) add("release", "Restart queued (simulated)");
  if (out.length) n.events = [...out.reverse(), ...n.events].slice(0, 40);
}

/* ---------- derived ---------- */
export const openAsks = (w: World) => w.asks.filter((a) => !a.res);
export function summary(w: World, win?: 1 | 2) {
  const ag = win ? w.agents.filter((a) => a.win === win) : w.agents;
  const working = ag.filter((a) => a.state !== "idle").length;
  const asks = openAsks(w).length;
  const err = ag.some((a) => a.state === "error");
  const disk = w.metrics.disk?.value;
  const lamp: "error" | "needs" | "ready" | "working" | "idle" = err
    ? "error"
    : asks
      ? "needs"
      : w.release.restart === "ready"
        ? "ready"
        : working
          ? "working"
          : "idle";
  return { total: ag.length, working, asks, disk, lamp, release: w.release.restart };
}

/** Generic effect of a person (or rule) answering an ask. Scripted gates add their own effects on top. */
export function applyResolve(w: World, id: string, key: string, by: string) {
  const a = w.asks.find((x) => x.id === id);
  if (!a || a.res) return;
  const opt = a.options.find((o) => o.key === key);
  a.res = { key, label: opt?.label ?? key, by };
  w.decisions.unshift({ id: `d-${w.decisions.length + 31}`, text: `${a.title}: ${opt?.label ?? key}`, by });
  const ag = w.agents.find((x) => x.ask === id);
  if (ag) {
    ag.ask = undefined;
    if (key === "approve" || key === "on" || key === "off" || key === "later") {
      ag.state = key === "approve" ? "idle" : "working";
      ag.verb = key === "approve" ? "Merged" : "Working";
      ag.sub = key === "approve" ? `merged by ${by}` : `decided: ${opt?.label}`;
    } else {
      ag.state = "waiting";
      ag.verb = "Held";
    }
  }
}
export const fmtN = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
