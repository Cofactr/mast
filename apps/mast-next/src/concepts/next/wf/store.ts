import { useSyncExternalStore } from "react";
import { nextApi } from "../../../api/engine";
import { toWfFile } from "../../../workflow/adapter";
import type { Definition as EditorDefinition } from "../../../workflow";
import type { PatchOperation } from "../../../api/generated/bridge/workflows";
import { store as world, type Agent, type Ask } from "../../../world";
import { modelOf, setBodyOrder } from "../proj/model";
import {
  autoLayout,
  newNode,
  outcomesOf,
  PRESETS,
  serialize,
  type EdgeF,
  type Kind,
  type NodeF,
  type Problem,
  type TriggerF,
  type WfFile,
} from "./schema";
import { validate } from "./validation";

/** Workflow files under `.mast/workflows/<name>.json` (simulated in local storage) with a layout sidecar, an editor state, a dry run and a fake runner. */
export interface Doc {
  name: string;
  workflowId?: string;
  savedText?: string;
  savedLayout?: string;
  text: string;
  layout: Record<string, { x: number; y: number }>;
  good: WfFile;
  err?: { line: number; msg: string };
  history: string[];
  future?: string[];
}
export type Sel = { t: "node" | "trigger" | "edge"; id: string } | null;
export interface Dry {
  at: string | null;
  path: { node: string; outcome?: string; note?: string }[];
  loops: Record<string, number>;
  done: boolean;
  auto: boolean;
}
export type RS = "running" | "waiting" | "done" | "auto";
export interface Run {
  name: string;
  nodes: Record<string, RS>;
  cur: string | null;
  loops: Record<string, number>;
  visits: Record<string, number>;
  status: "running" | "waiting" | "done";
  verb: string;
}
export interface S {
  docs: Record<string, Doc>;
  order: string[];
  active: string | null;
  sel: Sel;
  textOpen: boolean;
  textTab: "file" | "layout";
  dry: Dry | null;
  run: Run | null;
  dialog: { open: boolean; highlight?: string };
  speed: number;
  loopAsk: { from: string; on: string; to: string } | null;
  toast: string | null;
}
const subs = new Set<() => void>();
let s: S = {
  docs: {},
  order: [],
  active: null,
  sel: null,
  textOpen: true,
  textTab: "file",
  dry: null,
  run: null,
  dialog: { open: false },
  speed: 1,
  loopAsk: null,
  toast: null,
};
const set = (p: Partial<S>) => {
  s = { ...s, ...p };
  subs.forEach((f) => f());
};
export const subscribeWf = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export const getWf = () => s;
export const isDirty = (doc: Doc) => doc.text !== doc.savedText || JSON.stringify(doc.layout) !== doc.savedLayout;
export const useWf = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => s,
  );

export function parse(text: string): { file?: WfFile; err?: { line: number; msg: string } } {
  try {
    const f = JSON.parse(text) as WfFile;
    if (!f || typeof f !== "object" || !f.nodes || !Array.isArray(f.edges))
      return { err: { line: 1, msg: "not a workflow file (needs nodes and edges)" } };
    return { file: f };
  } catch (e) {
    const m = String((e as Error).message);
    const pos = /position (\d+)/.exec(m);
    const line = pos ? text.slice(0, Number(pos[1])).split("\n").length : 1;
    return { err: { line, msg: m.replace(/ in JSON at position.*/, "") } };
  }
}
const upd = (name: string, d: Partial<Doc>) => {
  set({ docs: { ...s.docs, [name]: { ...s.docs[name], ...d } } });
};
const uniq = (base: string) => {
  let n = base,
    i = 2;
  while (n in s.docs) n = `${base}-${i++}`;
  return n;
};

export const wf = {
  /** Replace all workflow files with the ones the API served. */
  hydrate(files: Record<string, WfFile>) {
    const docs = { ...s.docs };
    for (const [name, f] of Object.entries(files)) {
      if (!docs[name]) docs[name] = { name, text: serialize(f), layout: autoLayout(f), good: f, history: [] };
    }
    set({ docs });
  },
  /** Copy a preset into the project as .mast/workflows/<name>.json. */
  create(presetId: string, name?: string) {
    const p = PRESETS.find((x) => x.id === presetId) ?? PRESETS[PRESETS.length - 1];
    const nm = uniq(name ?? p.file.name);
    const file: WfFile = { ...structuredClone(p.file), name: nm };
    const text = serialize(file);
    s.docs[nm] = { name: nm, text, layout: autoLayout(file), good: file, history: [] };
    set({
      docs: { ...s.docs },
      order: [...s.order, nm],
      active: nm,
      sel: null,
      dry: null,
      dialog: { open: false },
      toast: `Copied to .mast/workflows/${nm}.json`,
    });
      return nm;
  },
  openStored(name: string, file: WfFile, workflowId: string, positions?: Record<string, { x: number; y: number }>) {
    name = uniq(name);
    const text = serialize(file);
    const layout = positions ?? autoLayout(file);
    set({ docs: { ...s.docs, [name]: { name, workflowId, savedText: text, savedLayout: JSON.stringify(layout), text, layout, good: file, history: [] } }, order: s.order.includes(name) ? s.order : [...s.order, name], active: name, sel: null, dry: null, dialog: { open: false } });
  },
  markSaved(name: string, workflowId: string, text: string, layout: Doc["layout"]) {
    upd(name, { workflowId, savedText: text, savedLayout: JSON.stringify(layout) });
  },
  /** Add a copy without switching to it (used by the project view's old editor). */
  /** Register or refresh a workflow file served by the bridge, without touching the others. */
  put(name: string, file: WfFile) {
    const text = serialize(file);
    if (s.docs[name]?.text === text) return;
    s.docs[name] = { name, text, layout: autoLayout(file), good: file, err: undefined, history: [] };
    set({ docs: { ...s.docs } });
  },
  createQuiet(presetId: string, name?: string): string {
    const p = PRESETS.find((x) => x.id === presetId) ?? PRESETS[PRESETS.length - 1];
    const nm = name ?? p.file.name;
    if (nm in s.docs) return nm;
    const file: WfFile = { ...structuredClone(p.file), name: nm };
    s.docs[nm] = { name: nm, text: serialize(file), layout: autoLayout(file), good: file, err: undefined, history: [] };
    set({ docs: { ...s.docs }, order: [...s.order, nm] });
      return nm;
  },
  open(name: string) {
    if (name in s.docs) set({ active: name, sel: null, dry: null });
  },
  close(name: string) {
    const { [name]: _x, ...rest } = s.docs;
    void _x;
    const order = s.order.filter((n) => n !== name);
    set({ docs: rest, order, active: s.active === name ? (order[0] ?? null) : s.active });
    },
  dialog(open: boolean, highlight?: string) {
    set({ dialog: { open, highlight } });
  },
  select(sel: Sel) {
    set({ sel });
  },
  toggleText() {
    set({ textOpen: !s.textOpen });
  },
  textTab(t: "file" | "layout") {
    set({ textTab: t });
  },
  setSpeed(n: number) {
    set({ speed: n });
  },
  clearToast() {
    set({ toast: null });
  },
  /** Text pane edit: parse; a good parse replaces the graph, a bad one keeps the last good graph (canvas goes read-only). */
  setText(name: string, text: string) {
    const d = s.docs[name];
    if (!d) return;
    const p = parse(text);
    if (p.file) {
      const f = p.file;
      const lay = { ...d.layout };
      for (const [id, pos] of Object.entries(autoLayout(f))) lay[id] ??= pos;
      upd(name, { text, good: f, err: undefined, layout: lay });
    } else upd(name, { text, err: p.err });
  },
  /** Canvas edit: change the parsed file, re-serialize it into the text pane. */
  edit(name: string, fn: (f: WfFile) => void) {
    const d = s.docs[name];
    if (!d || d.err) return;
    const f = structuredClone(d.good);
    fn(f);
    const lay = { ...d.layout };
    for (const [id, pos] of Object.entries(autoLayout(f))) lay[id] ??= pos;
    for (const id of Object.keys(lay)) if (id !== "__trigger" && !(id in f.nodes)) delete lay[id];
    upd(name, { text: serialize(f), good: f, layout: lay, history: [...d.history, d.text].slice(-50), future: [] });
  },
  undo(name: string) {
    const d = s.docs[name];
    const t = d?.history[d.history.length - 1];
    if (!d || t === undefined) return;
    const p = parse(t);
    if (p.file) upd(name, { text: t, good: p.file, err: undefined, history: d.history.slice(0, -1), future: [...(d.future ?? []), d.text] });
  },
  redo(name: string) {
    const d = s.docs[name];
    const t = d?.future?.[d.future.length - 1];
    if (!d || t === undefined) return;
    const p = parse(t);
    if (p.file) upd(name, { text: t, good: p.file, err: undefined, history: [...d.history, d.text].slice(-50), future: d.future!.slice(0, -1) });
  },
  moveNode(name: string, id: string, x: number, y: number) {
    const d = s.docs[name];
    if (d) upd(name, { layout: { ...d.layout, [id]: { x, y } } });
  },
  relayout(name: string) {
    const d = s.docs[name];
    if (d) upd(name, { layout: autoLayout(d.good) });
  },
  addNode(name: string, kind: Kind, at?: { x: number; y: number }, title?: string): string {
    const d = s.docs[name];
    let id = "";
    if (!d || d.err) return id;
    let n = 1;
    while (`${kind}-${n}` in d.good.nodes) n++;
    id = `${kind}-${n}`;
    wf.edit(name, (f) => {
      const nd = newNode(kind, n);
      if (title) nd.title = title;
      f.nodes[id] = nd;
    });
    const lay = { ...s.docs[name].layout };
    const ys = Object.entries(lay)
      .filter(([k]) => k !== id)
      .map(([, p]) => p.y);
    lay[id] = at ?? { x: 250 + (Object.keys(lay).length % 3) * 250, y: Math.max(50, ...ys) + 130 };
    upd(name, { layout: lay });
    set({ sel: { t: "node", id } });
    return id;
  },
  removeNode(name: string, id: string) {
    wf.edit(name, (f) => {
      delete f.nodes[id];
      f.edges = f.edges.filter((e) => e.from !== id && e.to !== id && e.loop?.onCap !== id);
      if (f.docs) f.docs = f.docs.filter((doc) => doc.step !== id);
      if (f.start === id) f.start = Object.keys(f.nodes)[0] ?? "";
    });
    set({ sel: null });
  },
  patchNode(name: string, id: string, p: Partial<NodeF>) {
    wf.edit(name, (f) => {
      const nd = f.nodes[id];
      if (!nd) return;
      Object.assign(nd, p);
      for (const k of Object.keys(p) as (keyof NodeF)[]) if (p[k] === undefined) delete nd[k];
    });
  },
  setOutcomes(name: string, id: string, outcomes: string[]) {
    wf.edit(name, (f) => {
      const nd = f.nodes[id];
      const old = outcomesOf(nd);
      nd.outcomes = outcomes;
      if (nd.kind === "gate" && nd.ask)
        nd.ask.options = outcomes
          .filter((o) => o !== nd.timeout?.outcome)
          .map((o) => ({ id: o, label: o[0].toUpperCase() + o.slice(1).replace(/_/g, " ") }));
      f.edges = f.edges.filter((e) => e.from !== id || outcomes.includes(e.on));
      void old;
    });
  },
  /** Set the one edge for an outcome (replaces any existing one). `loop` makes it a capped edge. */
  connect(name: string, from: string, on: string, to: string, loop?: EdgeF["loop"]) {
    wf.edit(name, (f) => {
      f.edges = f.edges.filter((e) => !(e.from === from && e.on === on));
      const e: EdgeF = { from, on, to };
      if (loop) e.loop = loop;
      f.edges.push(e);
    });
  },
  /** Move a step of the per-item body one place earlier or later (the chain of primary edges is rebuilt). */
  moveStep(name: string, id: string, dir: -1 | 1) {
    wf.edit(name, (f) => {
      const ids = modelOf(f).body.map((x) => x.id);
      const i = ids.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      setBodyOrder(f, ids);
    });
  },
  disconnect(name: string, from: string, on: string) {
    wf.edit(name, (f) => {
      f.edges = f.edges.filter((e) => !(e.from === from && e.on === on));
    });
  },
  setLoop(name: string, from: string, on: string, loop: EdgeF["loop"] | null) {
    wf.edit(name, (f) => {
      const e = f.edges.find((x) => x.from === from && x.on === on);
      if (!e) return;
      if (loop) e.loop = loop;
      else delete e.loop;
    });
  },
  setStart(name: string, id: string) {
    wf.edit(name, (f) => {
      f.start = id;
    });
  },
  setTrigger(name: string, t: Partial<TriggerF>) {
    wf.edit(name, (f) => {
      f.trigger = { ...f.trigger, ...t };
      for (const k of Object.keys(t) as (keyof TriggerF)[]) if (t[k] === undefined || t[k] === "") delete f.trigger[k];
    });
  },
  askLoop(v: S["loopAsk"]) {
    set({ loopAsk: v });
  },
  /** Does an edge from → to close a cycle through existing edges? (to can already reach from) */
  closesCycle(name: string, from: string, to: string) {
    const f = s.docs[name]?.good;
    if (!f) return false;
    const seen = new Set<string>([to]);
    const q = [to];
    while (q.length) {
      const u = q.pop()!;
      if (u === from) return true;
      for (const e of f.edges)
        if (e.from === u && !e.loop && !seen.has(e.to)) {
          seen.add(e.to);
          q.push(e.to);
        }
    }
    return false;
  },
  problems(name: string): Problem[] {
    const d = s.docs[name];
    return d ? validate(d.good) : [];
  },

  /* ---------- dry run ---------- */
  dryStart(name: string) {
    const d = s.docs[name];
    if (!d) return;
    set({ dry: { at: d.good.start, path: [{ node: d.good.start }], loops: {}, done: false, auto: false }, run: null });
    wf.dryArrive(name);
  },
  dryStop() {
    set({ dry: null });
  },
  dryArrive(name: string) {
    const d = s.docs[name];
    const dr = s.dry;
    if (!d || !dr || !dr.at) return;
    const nd = d.good.nodes[dr.at];
    if (nd.kind === "end") return set({ dry: { ...dr, done: true } });
    if (nd.kind === "gate" && nd.approve && nd.approve.by !== "you" && !nd.approve.destructive) {
      const o = outcomesOf(nd).find((x) => x === "approved") ?? outcomesOf(nd)[0];
      wf.dryPick(name, o, `auto-approved by rule ${nd.approve.by.replace(/^rule:/, "")}`);
    }
  },
  dryPick(name: string, outcome: string, note?: string) {
    const d = s.docs[name];
    const dr = s.dry;
    if (!d || !dr?.at || dr.done) return;
    const f = d.good;
    const e = f.edges.find((x) => x.from === dr.at && x.on === outcome);
    const path = dr.path.slice();
    path[path.length - 1] = { ...path[path.length - 1], outcome, note };
    if (!e) {
      set({ dry: { ...dr, path, done: true } });
      return;
    }
    const loops = { ...dr.loops };
    let to = e.to;
    let nn = note;
    if (e.loop) {
      const k = `${e.from}|${e.on}`;
      const c = loops[k] ?? 0;
      if (!e.loop.open && c >= (e.loop.cap ?? 3)) {
        to = e.loop.onCap!;
        loops[k] = 0;
        nn = `cap ${e.loop.cap} reached, took onCap`;
        path[path.length - 1].note = nn;
      } else loops[k] = c + 1;
    }
    set({ dry: { ...dr, at: to, path: [...path, { node: to }], loops } });
    wf.dryArrive(name);
  },
  /* ---------- the fake runner: nodes work, gates raise Required Actions in the shared world (so the inbox and vitals see them) ---------- */
  runStart(name: string) {
    const d = s.docs[name];
    if (!d || validate(d.good).some((p) => p.sev === "error")) return false;
    stopRun();
    const run: Run = { name, nodes: {}, cur: null, loops: {}, visits: {}, status: "running", verb: "Starting" };
    set({ run, dry: null, active: name });
    enter(name, d.good.start);
    return true;
  },
  runStop() {
    stopRun();
  },
};
let timer: ReturnType<typeof setTimeout> | null = null;
let unsub: (() => void) | null = null;
const wait = (ms: number, f: () => void) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(f, ms / s.speed);
};
function stopRun() {
  if (timer) clearTimeout(timer);
  timer = null;
  unsub?.();
  unsub = null;
  if (s.run && s.run.status !== "done") set({ run: { ...s.run, status: "done", cur: null } });
  world.mutate((w) => {
    for (const a of w.agents)
      if (a.id.startsWith("a-wf-") && a.state === "working") {
        a.state = "idle";
        a.verb = "Stopped";
      }
  });
}
const patchRun = (p: Partial<Run>) => {
  if (s.run) set({ run: { ...s.run, ...p } });
};
const VERBS: Record<string, string[]> = {
  agent: ["Reading the ticket", "Planning", "Editing files"],
  review: ["Reviewing the diff", "Commenting"],
  fanout: ["Dispatching workers"],
  wait: ["Waiting"],
};
function enter(name: string, id: string) {
  const d = s.docs[name];
  const r = s.run;
  if (!d || !r) return;
  const nd = d.good.nodes[id];
  if (!nd) return stopRun();
  const visits = { ...r.visits, [id]: (r.visits[id] ?? 0) + 1 };
  const pass = visits[id];
  if (nd.kind === "end") {
    patchRun({ nodes: { ...r.nodes, [id]: "done" }, cur: id, visits, status: "done", verb: nd.title });
    stopRun();
    return;
  }
  if (nd.kind === "gate" || nd.kind === "code") {
    const auto = nd.kind === "gate" && nd.approve && nd.approve.by !== "you" && !nd.approve.destructive;
    if (auto) {
      patchRun({ nodes: { ...r.nodes, [id]: "auto" }, cur: id, visits, verb: `${nd.title}: auto-approved` });
      const o = outcomesOf(nd).find((x) => x === "approved") ?? outcomesOf(nd)[0];
      wait(900, () => route(name, id, o));
      return;
    }
    const opts = outcomesOf(nd).filter((o) => o !== nd.timeout?.outcome);
    const ask: Ask = {
      id: `q-wf-${name}-${id}-${pass}`,
      kind: "Approval",
      title: nd.kind === "code" ? `${nd.title}: done editing?` : (nd.ask?.text.replace(/\{\{[^}]*\}\}/g, "…") ?? nd.title),
      detail: `Gate "${nd.title}" in workflow ${name} (pass ${pass})`,
      owner: name,
      age: "now",
      destructive: nd.approve?.destructive,
      options: opts.map((o, i) => ({
        key: o,
        label: o[0].toUpperCase() + o.slice(1).replace(/_/g, " "),
        primary: i === 0,
        danger: ["rejected", "abandoned", "dropped"].includes(o),
      })),
    };
    world.mutate((w) => {
      if (!w.asks.some((a) => a.id === ask.id)) w.asks.unshift(ask);
    });
    patchRun({ nodes: { ...r.nodes, [id]: "waiting" }, cur: id, visits, status: "waiting", verb: "Waiting for you" });
    unsub?.();
    unsub = world.subscribe(() => {
      const a = world.get().asks.find((x) => x.id === ask.id);
      if (a?.res) {
        unsub?.();
        unsub = null;
        patchRun({ status: "running" });
        route(name, id, a.res.key);
      }
    });
    return;
  }
  const verbs = VERBS[nd.kind] ?? ["Working"];
  patchRun({ nodes: { ...r.nodes, [id]: "running" }, cur: id, visits, status: "running", verb: verbs[0] });
  if (nd.kind === "agent" || nd.kind === "review")
    world.mutate((w) => {
      const aid = `a-wf-${id}`;
      const ag: Agent = {
        id: aid,
        name: `${name} · ${nd.title}`,
        hue: nd.kind === "review" ? "bromine" : "cobalt",
        perm: nd.perm ?? "auto",
        state: "working",
        verb: verbs[0],
        model: nd.model ?? "Sonnet",
        win: 1,
        pips: { done: 1, total: 3 },
        tools: [],
        used: [],
        subs: [],
        conv: [],
        started: "just now",
        calls: 3,
        syn: true,
        node: undefined,
      };
      const i = w.agents.findIndex((a) => a.id === aid);
      if (i >= 0) w.agents[i] = ag;
      else w.agents.push(ag);
    });
  let k = 0;
  const tick = () => {
    k++;
    const cur = s.run;
    if (!cur || cur.cur !== id) return;
    if (k < verbs.length) {
      patchRun({ verb: verbs[k] });
      world.mutate((w) => {
        const a = w.agents.find((x) => x.id === `a-wf-${id}`);
        if (a) {
          a.verb = verbs[k];
          a.pips = { done: Math.min(3, k + 1), total: 3 };
        }
      });
      wait(1400, tick);
    } else {
      const outs = outcomesOf(nd);
      const o =
        nd.kind === "review" && pass === 1 && outs.includes("changes_requested")
          ? "changes_requested"
          : outs.includes("approved")
            ? "approved"
            : outs[0];
      route(name, id, o);
    }
  };
  wait(1500, tick);
}
function route(name: string, id: string, outcome: string) {
  const d = s.docs[name];
  const r = s.run;
  if (!d || !r) return;
  world.mutate((w) => {
    const a = w.agents.find((x) => x.id === `a-wf-${id}`);
    if (a) {
      a.state = "idle";
      a.verb = "Done";
      a.pips = undefined;
    }
  });
  const e = d.good.edges.find((x) => x.from === id && x.on === outcome);
  if (!e) return stopRun();
  const loops = { ...r.loops };
  let to = e.to;
  if (e.loop) {
    const k = `${e.from}|${e.on}`;
    const c = loops[k] ?? 0;
    if (!e.loop.open && c >= (e.loop.cap ?? 3)) {
      to = e.loop.onCap!;
      loops[k] = 0;
    } else loops[k] = c + 1;
  }
  patchRun({ nodes: { ...r.nodes, [id]: "done" }, loops });
  wait(500, () => enter(name, to));
}

if (typeof window !== "undefined") (window as unknown as { __wf: unknown }).__wf = { wf, getWf };

/** Persistence boundary for workflow drafts and immutable versions. */
export const workflowRepository = {
  library: () => nextApi.workflowLibrary(),
  project: (projectId: string) => nextApi.projectWorkflow(projectId),
  async loadProject(projectId: string, documentName: string) {
    const selected = await nextApi.projectWorkflow(projectId);
    if (!selected) return null;
    const file = toWfFile(selected.effectiveDefinition as unknown as EditorDefinition);
    wf.put(documentName, file);
    const doc = s.docs[documentName];
    if (doc && selected.layout) upd(documentName, { layout: Object.fromEntries(Object.entries(selected.layout.positions).filter((entry): entry is [string, { x: number; y: number }] => entry[1] !== undefined)) });
    return selected;
  },
  inspect: (text: string) => nextApi.inspectWorkflow(text),
  preview: (projectId: string, versionId: string, overrides: PatchOperation[]) =>
    nextApi.previewWorkflow(projectId, versionId, overrides),
  async saveVersion(workflowId: string, versionId: string, doc: Doc, operationId: string) {
    const inspection = await nextApi.inspectWorkflow(doc.text);
    if (!inspection.definition || inspection.problems.length) return inspection;
    const result = await nextApi.workflowAction({
      type: "saveVersion",
      operationId,
      version: { id: versionId, workflowId, definition: inspection.definition, layout: { positions: doc.layout } },
    });
    if (result.status !== "done") throw new Error("The workflow version was not saved.");
    return inspection;
  },
  async selectProject(projectId: string, expectedEffectiveVersionId: string | null, versionId: string, overrides: PatchOperation[], effectiveVersionId: string, operationId: string) {
    return nextApi.workflowAction({ type: "setProject", projectId, expectedEffectiveVersionId, versionId, overrides, effectiveVersionId: overrides.length ? effectiveVersionId : versionId, operationId });
  },
};
