import { workingChatsByProject } from "./workingChats";
import type { Hue } from "../../dots";
import { NODE_H, NODE_W, WORKFLOWS, type WorkflowDef } from "../../workflows";
import type { Agent, Ask, NS, Panel } from "../../world";
import { type Domain } from "../../api/domain";
import { project } from "../next/proj/sim";
import { modelFor } from "../next/proj/sim";
import { PROJECTS } from "../../api/synthetic-projects";
import { modelOf } from "../next/proj/model";
import { PRESETS } from "../next/wf/schema";

/** Domain-space layout of the map and adapters that turn the shared world store into per-workflow node states. */
export const RW = 1100,
  RH = 600;
const lin = (id: string, title: string, note: string, nodes: [string, WorkflowDef["nodes"][0]["kind"], string][]): WorkflowDef => ({
  id,
  title,
  note,
  w: 8 + nodes.length * 162,
  h: 72,
  nodes: nodes.map(([nid, kind, t], i) => ({ id: nid, kind, title: t, x: 8 + i * 162, y: 14 })),
  edges: nodes
    .slice(1)
    .map(([nid], i) => ({ from: nodes[i][0], to: nid, on: nodes[i][1] === "review" || nodes[i][1] === "gate" ? "approved" : "done" })),
});
export const DEFS: Record<string, WorkflowDef> = {
  ...WORKFLOWS,
  "display-qa": lin("display-qa", "Nightly display QA", "wait → one run per screen → screenshots → review → report", [
    ["t", "wait", "Nightly 02:00"],
    ["fan", "fanout", "Per screen"],
    ["shots", "code", "Screenshots"],
    ["cmp", "review", "Compare to baseline"],
    ["rep", "end", "Report"],
  ]),
  "link-check": lin("link-check", "Docs link check", "scan → fix → ready to merge (approved by a rule)", [
    ["scan", "code", "Scan links"],
    ["fix", "agent", "Fix links"],
    ["gate", "gate", "Ready to merge"],
    ["end", "end", "Done"],
  ]),
  "disk-guard": lin("disk-guard", "Disk guard", "every 15 min · stops jobs below 50 GB", [
    ["t", "wait", "Every 15 min"],
    ["chk", "code", "Check disk"],
    ["clean", "agent", "Clean caches"],
    ["end", "end", "Done"],
  ]),
};
const flowDef = (pid: string): WorkflowDef => {
  const M = modelOf(PRESETS.find((p) => p.id === PROJECTS[pid].preset)!.file);
  const k = (n: { kind: string }) =>
    (n.kind === "gate" || n.kind === "review" ? "gate" : n.kind === "fanout" ? "fanout" : "agent") as WorkflowDef["nodes"][0]["kind"];
  return lin(`flow-${pid}`, "Northwind project", "generated from the workflow file", [
    ...M.pre.map((s) => [s.id, k(s.node), s.node.short ?? s.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]),
    ...(M.fan ? [[M.fan.id, "fanout", M.fan.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]] : []),
    ...M.post.map((s) => [s.id, k(s.node), s.node.short ?? s.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]),
    ["end", "end", "Done"],
  ]);
};
for (const pid of ["depot", "quotes", "portal"]) DEFS[`flow-${pid}`] = flowDef(pid);
export interface RegionDef {
  id: string;
  name: string;
  sub: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  col?: number;
  row?: number;
  wfs: { id: string; x: number; y: number }[];
}
export const REGIONS: RegionDef[] = [
  { id: "mast", name: "Mast", sub: "engine and app", x: 0, y: 0, wfs: [{ id: "task-board", x: 40, y: 170 }] },
  {
    id: "nextgen",
    name: "Next-gen app",
    sub: "prototype and showcase",
    x: 1200,
    y: 0,
    wfs: [
      { id: "pipeline", x: 40, y: 170 },
      { id: "display-qa", x: 40, y: 340 },
    ],
  },
  { id: "bench", name: "Benchmarks", sub: "nightly recordings", x: 0, y: 700, wfs: [{ id: "bench", x: 40, y: 170 }] },
  {
    id: "ops",
    name: "Docs and ops",
    sub: "link check, disk guard",
    x: 1200,
    y: 700,
    wfs: [
      { id: "link-check", x: 40, y: 170 },
      { id: "disk-guard", x: 40, y: 340 },
    ],
  },
];
export const WORLD = { w: 2300, h: 1300 };
export const regionOf = (wf: string) => REGIONS.find((r) => r.wfs.some((x) => x.id === wf))!;

const kindOf = (n: { kind: string }) =>
  (n.kind === "gate" || n.kind === "review" ? "gate" : n.kind === "fanout" ? "fanout" : "agent") as WorkflowDef["nodes"][0]["kind"];
const flows = new WeakMap<object, Record<string, WorkflowDef>>();
/** The drawn workflows. The walkthrough has its hand-made set; on the real store each project's workflow file is drawn as `flow-<project>`. */
export function defsOf(w: Domain): Record<string, WorkflowDef> {
  if (w.source === "stand-in") return DEFS;
  const cached = flows.get(w.standIn);
  if (cached) return cached;
  const out: Record<string, WorkflowDef> = {};
  for (const m of w.standIn.projectMeta) {
    const M = modelFor(w, m.id);
    out[`flow-${m.id}`] = lin(`flow-${m.id}`, M.f.title ?? m.name, "", [
      ...M.pre.map((s) => [s.id, kindOf(s.node), s.node.short ?? s.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]),
      ...(M.fan ? [[M.fan.id, "fanout", M.fan.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]] : []),
      ...M.post.map((s) => [s.id, kindOf(s.node), s.node.short ?? s.node.title] as [string, WorkflowDef["nodes"][0]["kind"], string]),
      ["end", "end", "Done"],
    ]);
  }
  flows.set(w.standIn, out);
  return out;
}
/** The map's regions: the walkthrough's, or the store's layout (with an automatic place for projects it has no position for). */
export const regionsOf = (w: Domain): RegionDef[] => (w.source === "stand-in" ? REGIONS : w.standIn.canvas.regions);
/** The map's geometry for a domain. The walkthrough keeps its hand-placed layout; the store's is drawn from its own regions. */
export function geoOf(w: Domain, spacious: boolean): Geo {
  if (w.source === "stand-in") return spacious ? SPACIOUS : CLASSIC;
  const defs = defsOf(w);
  const regions = w.standIn.canvas.regions;
  const world = w.standIn.canvas.size.w ? w.standIn.canvas.size : { w: RW, h: RH };
  if (!spacious) return { spacious: false, defs, regions, RW, RH, WORLD: world, NW: NODE_W, NH: NODE_H };
  const sp = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, relayout(v)]));
  return { spacious: true, defs: sp, regions, RW, RH, WORLD: world, NW: SPACE.NW, NH: SPACE.NH };
}

export interface NodeView {
  state: NS;
  ask?: string;
  verbs?: string[];
  hue?: Hue;
  detail?: string;
  panels: Panel[];
  agent?: Agent;
  note?: string;
}
export interface WfView {
  ns: Record<string, NS>;
  cur: string | null;
  loops: Record<string, number>;
  nodes: Record<string, NodeView>;
  runTitle: string;
  live: boolean;
}

const base = (def: WorkflowDef, ns: Record<string, NS>, extra: Partial<WfView> = {}): WfView => ({
  ns,
  cur: null,
  loops: {},
  runTitle: "no run today",
  live: false,
  ...extra,
  nodes: Object.fromEntries(def.nodes.map((n) => [n.id, { state: ns[n.id] ?? "pending", panels: [] }])),
});
/** The run a project is doing now: its most recently started one that is running or waiting. */
export function activeRun(w: Domain, pid: string) {
  return Object.values(w.standIn.runs)
    .filter((r) => r.wf === `project-workflow:${pid}` && (r.state === "running" || r.state === "waiting"))
    .sort((a, b) => (b.started || "").localeCompare(a.started || ""))[0];
}
export function wfView(id: string, w: Domain): WfView {
  const def = defsOf(w)[id];
  const ag = (i: string) => w.standIn.chats.find((a) => a.id === i);
  const ask = (i: string) => w.standIn.decisions.find((a) => a.id === i);
  if (id === "pipeline") {
    const run = w.standIn.runs["r-pipe"] ??
      w.standIn.runs["r-13"] ?? { ns: {}, cur: null, loops: {}, title: "no run today", state: "done" as const, panels: [] };
    const v = base(
      def,
      { ...run.ns },
      { cur: run.cur, loops: run.loops, runTitle: run.title, live: run.state === "running" || run.state === "waiting" },
    );
    for (const n of def.nodes) {
      const nv = v.nodes[n.id];
      nv.panels = run.panels.filter((p) => p.node === n.id);
      nv.agent = w.standIn.chats.find((a) => a.node === n.id);
      const g = nv.panels.find((p) => p.k === "gate");
      if (g?.k === "gate" && ask(g.ask)) nv.ask = g.ask;
      if (n.id === "review" && run.ns.review === "waiting") {
        const k = `q-review-${(run.loops.review ?? 0) + 1}`;
        if (ask(k)) nv.ask = k;
      }
      const a = [...nv.panels].reverse().find((p) => p.k === "agent" && p.state === "working");
      if (a?.k === "agent") {
        nv.verbs = a.verbs;
        nv.hue = a.hue;
        nv.detail = a.pips ? `${a.pips.done}/${a.pips.total}` : undefined;
      }
      if (run.ns[n.id] === "running" && !nv.verbs) {
        const d = [...nv.panels].reverse().find((p) => p.k === "deck");
        const live = d?.k === "deck" ? d.steps.find((s) => s.state === "running") : undefined;
        nv.verbs = [live ? `${live.title}` : "Working"];
        nv.hue = "clover";
        nv.detail = live?.log;
      }
    }
    return v;
  }
  if (id === "task-board") {
    const q = ask("q-merge-docs");
    const d6 = ag("a-card");
    const merged = !!q?.res && q.res.key === "approve";
    const ns: Record<string, NS> = {
      coord: "running",
      "w-a": d6?.state === "working" ? "running" : "done",
      "w-b": "done",
      "w-c": "done",
      "g-a": "pending",
      "g-b": q ? (q.res ? (merged ? "done" : "waiting") : "waiting") : "pending",
      "g-c": "done",
      release: merged ? "running" : "pending",
      done: "pending",
    };
    const v = base(def, ns, { cur: "coord", live: true, runTitle: "Task board · coordinator open" });
    v.nodes.coord.agent = ag("a-coord");
    v.nodes.coord.verbs = ["Waiting for workers"];
    v.nodes.coord.hue = "cobalt";
    v.nodes["w-a"].agent = d6;
    if (d6?.state === "working") {
      v.nodes["w-a"].verbs = [d6.verb];
      v.nodes["w-a"].hue = d6.hue;
      v.nodes["w-a"].detail = d6.pips ? `${d6.pips.done}/${d6.pips.total}` : undefined;
    }
    v.nodes["w-b"].agent = ag("a-docs");
    if (q && !q.res) v.nodes["g-b"].ask = q.id;
    if (merged) {
      v.nodes.release.verbs = ["Merging and releasing"];
      v.nodes.release.hue = "clover";
    }
    return v;
  }
  if (id.startsWith("flow-")) {
    const pid = id.slice(5);
    const live = w.source === "next" ? activeRun(w, pid) : undefined;
    if (live && def) {
      const ids = new Set(def.nodes.map((n) => n.id));
      const ns: Record<string, NS> = {};
      for (const n of def.nodes) ns[n.id] = "pending";
      for (const [k, v] of Object.entries(live.ns))
        if (ids.has(k)) ns[k] = v === ("planned" as NS) ? "pending" : v === ("completed" as NS) ? "done" : v;
      // a run inside the fan-out is on a step of one item, which the lane does not draw: the lane's current step is the fan-out
      const fan = project(w, pid).model.fan?.id;
      const inLane = !!live.cur && ids.has(live.cur);
      if (!inLane && fan && ids.has(fan)) ns[fan] = live.state === "waiting" ? "waiting" : "running";
      return base(def, ns, {
        cur: inLane ? live.cur : fan && ids.has(fan) ? fan : null,
        live: true,
        loops: live.loops,
        runTitle: live.title,
      });
    }
    if (w.source === "next") return base(def, {}, { runTitle: "", live: false });
    const p = project(w, pid);
    const M = p.model;
    const ns: Record<string, NS> = {};
    M.pre.forEach((s) => {
      ns[s.id] = p.planned ? "done" : p.started ? "running" : "pending";
    });
    if (M.fan) ns[M.fan.id] = !p.planned ? "pending" : p.need ? "waiting" : "running";
    M.post.forEach((s) => {
      ns[s.id] = "pending";
    });
    ns.end = "pending";
    const v = base(def, ns, {
      cur: p.started && M.fan ? M.fan.id : null,
      live: p.started,
      runTitle: p.planned ? `${p.merged} of ${p.total} items merged` : p.started ? "planning" : w.source === "next" ? "Not started" : "Linear project · not started",
    });
    return v;
  }
  if (id === "bench") {
    const b = ag("a-bench");
    const st = b?.state;
    const ns: Record<string, NS> = {
      build: "done",
      warm: "done",
      record: st === "working" ? "running" : st === "needs" ? "stopped" : "done",
      analyse: "pending",
      report: "pending",
      stopped: st === "needs" ? "stopped" : "pending",
    };
    const v = base(def, ns, { cur: "record", live: st === "working", runTitle: "Nightly benchmark · tauri-app" });
    v.nodes.record.agent = b;
    if (st === "working") {
      v.nodes.record.verbs = [b!.verb];
      v.nodes.record.hue = "fir";
      v.nodes.record.detail = b!.pips ? `${b!.pips.done}/${b!.pips.total}` : undefined;
    }
    return v;
  }
  if (id === "disk-guard")
    return base(
      def,
      { t: "done", chk: "done", clean: "pending", end: "pending" },
      { runTitle: `last check 14:10 · ${w.standIn.metrics.disk?.value ?? "?"} GB free` },
    );
  if (id === "link-check")
    return base(
      def,
      { scan: "done", fix: "done", gate: "auto", end: "done" },
      { runTitle: "last run yesterday · gate auto-approved by rule allow-docs-merge" },
    );
  return base(def, {}, { runTitle: "next run 02:00" });
}

/** Where an open ask lives on the map (node if the workflow has one, otherwise the project). */
export function askHome(a: Ask, w: Domain): { project: string; wf?: string; node?: string } {
  if (a.project) {
    const defs = defsOf(w);
    const wfid =
      w.source === "stand-in"
        ? ["depot", "quotes", "portal"].includes(a.project)
          ? `flow-${a.project}`
          : undefined
        : defs[`flow-${a.project}`]
          ? `flow-${a.project}`
          : undefined;
    return { project: a.project, ...(wfid ? { wf: wfid, node: defs[wfid].nodes.find((n) => n.kind === "fanout")?.id } : {}) };
  }
  for (const r of regionsOf(w))
    for (const x of r.wfs) {
      const v = wfView(x.id, w);
      for (const [n, nv] of Object.entries(v.nodes)) if (nv.ask === a.id) return { project: r.id, wf: x.id, node: n };
    }
  // the store's asks all name their project; the guesses below are the walkthrough's
  if (w.source !== "stand-in") return { project: regionsOf(w)[0]?.id ?? "" };
  return { project: /bench/.test(a.owner) ? "bench" : /docs|d6|fix/.test(a.owner) ? "mast" : "nextgen" };
}
export function regionStatus(r: RegionDef, w: Domain) {
  const asks = w.standIn.decisions.filter((a) => !a.res && askHome(a, w).project === r.id).length;
  const live = w.source === "next"
    ? workingChatsByProject(w.core.global.chats).get(r.id) ?? 0
    : r.wfs.filter((x) => defsOf(w)[x.id] && wfView(x.id, w).live).length;
  return { needs: asks, live, status: (asks ? "needs" : live ? "working" : "idle") as "needs" | "working" | "idle" };
}

/** Plain-word names for step kinds, shown on the map and in sheets. */
export const KIND_WORD: Record<string, string> = {
  agent: "agent step",
  gate: "approval",
  review: "review",
  code: "you edit",
  fanout: "one per item",
  wait: "wait",
  end: "end",
};

/** Geometry the map draws with. The classic one is the hand-placed layout; the spacious one is computed by an auto-layout with roomy columns and rows. */
export interface Geo {
  spacious: boolean;
  defs: Record<string, WorkflowDef>;
  regions: RegionDef[];
  RW: number;
  RH: number;
  WORLD: { w: number; h: number };
  NW: number;
  NH: number;
}
export const CLASSIC: Geo = { spacious: false, defs: DEFS, regions: REGIONS, RW, RH, WORLD, NW: NODE_W, NH: NODE_H };

export const SPACE = { NW: 176, NH: 84, CG: 120, RG: 48, GRID: 8 };
const snap = (v: number) => Math.round(v / SPACE.GRID) * SPACE.GRID;
/** Layered auto-layout: columns by longest path, rows centred on their predecessors, loops routed below everything they span. */
export function relayout(d: WorkflowDef): WorkflowDef {
  const { NW, NH, CG, RG } = SPACE;
  const fwd = d.edges.filter((e) => !e.loop);
  const layer: Record<string, number> = {};
  d.nodes.forEach((n) => {
    layer[n.id] = 0;
  });
  for (let i = 0; i < d.nodes.length; i++) for (const e of fwd) layer[e.to] = Math.max(layer[e.to], layer[e.from] + 1);
  const maxL = Math.max(...Object.values(layer));
  const P = NH + RG;
  const y: Record<string, number> = {};
  const idx = (id: string) => d.nodes.findIndex((n) => n.id === id);
  for (let l = 0; l <= maxL; l++) {
    const row = d.nodes
      .filter((n) => layer[n.id] === l)
      .map((n) => {
        const ps = fwd
          .filter((e) => e.to === n.id)
          .map((e) => y[e.from])
          .filter((v) => v !== undefined);
        return { id: n.id, want: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : n.y };
      });
    row.sort((a, b) => a.want - b.want || idx(a.id) - idx(b.id));
    let prev = -1e9;
    const placed = row.map((r) => {
      prev = Math.max(r.want, prev + P);
      return prev;
    });
    const shift = row.reduce((a, r) => a + r.want, 0) / row.length - placed.reduce((a, b) => a + b, 0) / placed.length;
    row.forEach((r, i) => {
      y[r.id] = placed[i] + shift;
    });
  }
  const minY = Math.min(...Object.values(y));
  const nodes = d.nodes.map((n) => ({ ...n, x: 8 + layer[n.id] * (NW + CG), y: snap(y[n.id] - minY) }));
  const pos = (id: string) => nodes.find((n) => n.id === id)!;
  const bottom = Math.max(...nodes.map((n) => n.y + NH));
  let loopDepth = 0;
  const used: { a: number; b: number; depth: number }[] = [];
  const edges = d.edges.map((e) => {
    if (!e.loop) return e;
    const a = pos(e.from),
      b = pos(e.to);
    const lo = Math.min(a.x, b.x),
      hi = Math.max(a.x, b.x) + NW;
    const under = Math.max(...nodes.filter((n) => n.x + NW >= lo && n.x <= hi).map((n) => n.y + NH));
    let depth = under - (a.y + NH) + 36;
    for (const u of used) if (u.a < hi && lo < u.b) depth = Math.max(depth, u.depth + 34);
    used.push({ a: lo, b: hi, depth });
    loopDepth = Math.max(loopDepth, depth + (a.y + NH) - bottom);
    return { ...e, arc: depth };
  });
  return { ...d, nodes, edges, w: (maxL + 1) * NW + maxL * CG + 16, h: bottom + (loopDepth ? loopDepth + 36 : 8) };
}
const spDefs: Record<string, WorkflowDef> = Object.fromEntries(Object.entries(DEFS).map(([k, v]) => [k, relayout(v)]));
const TITLE = 120,
  GAP = 70;
const F_REGIONS: RegionDef[] = [
  { ...REGIONS[0], col: 0, row: 0 },
  { ...REGIONS[1], col: 1, row: 0 },
  {
    id: "depot",
    name: "Depot dashboard",
    sub: "Northwind project",
    x: 0,
    y: 0,
    col: 2,
    row: 0,
    wfs: [{ id: "flow-depot", x: 40, y: 170 }],
  },
  { id: "portal", name: "Supplier portal", sub: "GitHub issues", x: 0, y: 0, col: 3, row: 0, wfs: [{ id: "flow-portal", x: 40, y: 170 }] },
  { ...REGIONS[2], col: 0, row: 1 },
  { ...REGIONS[3], col: 1, row: 1 },
  {
    id: "quotes",
    name: "Supplier quotes",
    sub: "Northwind project",
    x: 0,
    y: 0,
    col: 2,
    row: 1,
    wfs: [{ id: "flow-quotes", x: 40, y: 170 }],
  },
];
function spaciousRegions(): { regions: RegionDef[]; RW: number; RH: number; WORLD: { w: number; h: number } } {
  const gx = 100,
    gy = 100;
  const flow = F_REGIONS.map((r) => {
    let y = TITLE;
    const wfs = r.wfs.map((x) => {
      const p = { id: x.id, x: 40, y: y + 50 };
      y += 50 + spDefs[x.id].h + GAP;
      return p;
    });
    return { r, wfs, w: Math.max(...wfs.map((x) => x.x + spDefs[x.id].w + 40)), h: y };
  });
  const cell = (f: { r: RegionDef }) => ({ c: f.r.col ?? (f.r.x ? 1 : 0), r: f.r.row ?? (f.r.y ? 1 : 0) });
  const cols = [0, 1, 2, 3].map((c) => Math.max(1000, ...flow.filter((f) => cell(f).c === c).map((f) => f.w))),
    rows = [0, 1].map((r) => Math.max(0, ...flow.filter((f) => cell(f).r === r).map((f) => f.h)));
  const xs = [0, cols[0] + gx, cols[0] + cols[1] + gx * 2, cols[0] + cols[1] + cols[2] + gx * 3],
    ys = [0, rows[0] + gy];
  const regions = flow.map((f) => ({ ...f.r, x: xs[cell(f).c], y: ys[cell(f).r], w: cols[cell(f).c], h: rows[cell(f).r], wfs: f.wfs }));
  return {
    regions,
    RW: Math.max(...cols),
    RH: Math.max(...rows),
    WORLD: { w: cols[0] + cols[1] + cols[2] + cols[3] + gx * 3, h: rows[0] + rows[1] + gy },
  };
}
export const SPACIOUS: Geo = { spacious: true, defs: spDefs, ...spaciousRegions(), NW: SPACE.NW, NH: SPACE.NH };
