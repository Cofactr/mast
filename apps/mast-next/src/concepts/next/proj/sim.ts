import type { Ask } from "../../../world";
import type { WfFile } from "../wf/schema";
import { projectOf, type Domain } from "../../../api/domain";
import { applicable, columnsOf, fileOf, isGate, modelOf, sourceOf, type Flags, type Model, type Source, type Step } from "./model";
import { PRESETS } from "../wf/schema";

/** The mocked state of Mast Next's projects. Every project is a workflow file plus a list of items; Board columns, lanes, asks and evidence all come from the file. Synthetic data. */
export interface ItemSeed {
  id: string;
  title: string;
  /** The planner's reason for holding this ticket back, when it is held. */ hold?: string;
  /** A step id, 'merged', or 'queued' (waits for `dep`). */ at: string;
  flags?: Flags;
  dep?: string;
  pr?: number;
  /** Explicit ask ids for steps whose ask already exists in the world. */ ask?: Record<string, string>;
  /** Text and answers for a side gate (a row ask). */ q?: string;
  opts?: { key: string; label: string }[];
}
/** A project's record from the domain. Every project in the domain has one. */
// a project the store lists before its snapshot has loaded has no record yet: it reads as an empty one, never as undefined
const metaOf = (w: Domain, pid: string) =>
  projectOf(w, pid) ?? { id: pid, name: pid, workflowDoc: "", preset: "", idPrefix: pid, started: false, planned: false };
const UNATTACHED_WORKFLOW: WfFile = { version: 1, name: "unattached", title: "No workflow", trigger: { kind: "manual" }, start: "", nodes: {}, edges: [] };
/** The workflow file a project is drawn from: the domain's copy, else the preset it started from. */
const fileFor = (w: Domain, pid: string): WfFile => {
  const m = metaOf(w, pid);
  if (w.source === "next") return w.standIn.workflows[m.workflowDoc] ?? UNATTACHED_WORKFLOW;
  return w.standIn.workflows[m.workflowDoc] ?? (m.workflowDoc ? fileOf(m.workflowDoc, m.preset) : PRESETS[0].file);
};
export const modelFor = (w: Domain, pid: string): Model => modelOf(fileFor(w, pid));
// A workflow trigger describes a template, not a project's actual ticket source.
// The project record does not currently carry a project-wide source.
export const sourceFor = (w: Domain, pid: string): Source => w.source === "next" ? { kind: "none", text: "" } : sourceOf(fileFor(w, pid));
// the model the item's position is measured against: the preset the project started from, or its own file when that preset is not one of ours
const presetModel = (w: Domain, pid: string) => modelOf(w.source === "next" ? fileFor(w, pid) : (PRESETS.find((p) => p.id === metaOf(w, pid).preset)?.file ?? fileFor(w, pid)));

/* ---------- ids and asks ---------- */
const n3 = (id: string) => {
  const d = /(\d+)$/.exec(id);
  return d ? d[1].slice(-3).replace(/^0+(?=\d)/, "") : id.toLowerCase().replace(/[^a-z0-9]+/g, "-");
};
export const askId = (w: Domain, pid: string, item: string, step: string, round = 1) =>
  `q-${metaOf(w, pid).idPrefix}-${step}-${n3(item)}${round > 1 ? `-${round}` : ""}`;
const get = (w: Domain, id: string) => w.standIn.decisions.find((a) => a.id === id);
const idOf = (w: Domain, pid: string, seed: ItemSeed, step: string, round = 1) =>
  (round === 1 && seed.ask?.[step]) || askId(w, pid, seed.id, step, round);
export const seedsOf = (w: Domain, pid: string) => w.standIn.items[pid] ?? [];
export const itemOf = (w: Domain, pid: string, id: string) => (projectOf(w, pid) ? seedsOf(w, pid).find((s) => s.id === id) : undefined);
const resolveInputs = (M: Model, step: Step) =>
  (step.node.inputs ?? []).map((i) => (i === "work" ? (M.body.slice(0, step.idx).some((s) => s.node.makes) ? "pr" : "branch") : i));
const opt = (key: string, label: string, primary?: boolean) => ({ key, label, ...(primary ? { primary: true } : {}) });
/** The ask a gate raises for an item. Its kind, buttons and evidence follow the gate type and its inputs, not the step name. */
export function mkAsk(w: Domain, pid: string, M: Model, seed: ItemSeed, step: Step, round = 1): Ask {
  const n = step.node;
  const tp = n.tp ?? (n.kind === "review" ? "review" : "approve");
  const inputs = resolveInputs(M, step);
  const hasPr = inputs.includes("pr");
  const noun = M.body.slice(0, step.idx).some((s) => s.node.makes) ? `PR #${seed.pr ?? 480} (${seed.id})` : `the branch for ${seed.id}`;
  let title = (n.ask?.text ?? n.title).split(". ")[0].replace("<ID>", seed.id).replace("<TITLE>", seed.title).replace("<PR>", noun);
  if (n.side && seed.q) title = `Row 7: ${seed.q}`;
  if (round > 1)
    title = /^Ready for review:/.test(title) ? title.replace("Ready for review:", "Ready for review again:") : `${title} (round ${round})`;
  const detail =
    round > 1
      ? "Your comments are fixed. Tests pass."
      : tp === "handoff"
        ? "Approved and the checks are green. You merge; the worker never does."
        : tp === "review"
          ? hasPr
            ? "Draft PR · headless screenshots of each UI state attached."
            : "The branch is pushed. Review it before a PR is opened."
          : tp === "approve"
            ? "Branch pushed (committed and pushed without asking). Open a draft PR?"
            : tp === "choose"
              ? "Storybook design loop · two mocks, options artifact attached."
              : `A row in the decision sheet is undecided. ${seed.title} waits for an answer.`;
  const options: Ask["options"] =
    tp === "choose" || tp === "ask"
      ? (seed.opts ?? n.ask?.options?.map((o) => ({ key: o.id, label: o.label })) ?? []).map((o, i) => ({
          ...o,
          ...(i === 0 ? { primary: true } : {}),
        }))
      : tp === "review"
        ? [opt("approve", "Approve", true), opt("changes", "Request changes")]
        : [opt("approve", n.act ?? (tp === "handoff" ? "Merge" : "Approve"), true), opt("hold", "Hold")];
  return {
    id: idOf(w, pid, seed, step.id, round),
    kind: tp === "handoff" ? "Ready to merge" : tp === "review" || tp === "approve" ? "Approval" : "Question",
    title,
    detail,
    owner: seed.id,
    age: "now",
    options,
    project: pid,
    ticket: seed.id,
    cat: tp,
    step: step.id,
    inputs,
    round,
    ...(tp === "approve" ? { batch: `${n.short ?? n.title} asks` } : {}),
  };
}

/* ---------- where an item is ---------- */
export interface ItemState {
  cur: Step | null;
  done: Set<string>;
  steps: Step[];
  blocked: boolean;
  merged: boolean;
  fixing: number;
  sideAsk?: Ask;
  ask?: Ask;
  backTo?: string;
}
function seedDone(w: Domain, pid: string, seed: ItemSeed): Set<string> {
  const M0 = presetModel(w, pid);
  const steps = applicable(M0.body, seed.flags);
  if (seed.at === "merged") return new Set(steps.map((s) => s.id));
  if (seed.at === "queued") return new Set();
  const host = M0.body.find((s) => s.id === seed.at) ? seed.at : Object.entries(M0.side).find(([, g]) => g === seed.at)?.[0];
  const i = steps.findIndex((s) => s.id === host);
  return new Set(i < 0 ? [] : steps.slice(0, i).map((s) => s.id));
}
const rounds = (w: Domain, pid: string, seed: ItemSeed, step: string) => {
  let r = 1;
  let last: Ask | undefined;
  while (get(w, idOf(w, pid, seed, step, r))) {
    last = get(w, idOf(w, pid, seed, step, r));
    r++;
  }
  return { r: r - 1, last };
};
export function stateOf(w: Domain, pid: string, M: Model, seed: ItemSeed, memo: Record<string, ItemState> = {}): ItemState {
  if (memo[seed.id]) return memo[seed.id];
  const steps = applicable(M.body, seed.flags);
  const done = seedDone(w, pid, seed);
  const out: ItemState = { cur: null, done, steps, blocked: false, merged: false, fixing: 0 };
  memo[seed.id] = out;
  if (seed.at === "queued" && seed.dep) {
    const dep = seedsOf(w, pid).find((x) => x.id === seed.dep);
    if (!dep || !stateOf(w, pid, M, dep, memo).merged) {
      out.blocked = true;
      return out;
    }
  }
  let reached = -1;
  steps.forEach((s, k) => {
    if (!isGate(s.node) && !s.node.side) {
      return;
    }
    const { r, last } = rounds(w, pid, seed, s.id);
    if (!last) return;
    if (last.res && last.res.key !== "hold" && last.res.key !== "changes") {
      done.add(s.id);
      reached = Math.max(reached, k);
    } else if (last.res?.key === "changes") {
      out.fixing = r + 1;
      out.backTo = M.back[s.id];
      reached = Math.max(reached, k - 1);
    } else {
      reached = Math.max(reached, k);
      out.ask = last;
    }
  });
  // a side gate hanging off a step
  for (const [host, g] of Object.entries(M.side)) {
    const { last } = rounds(w, pid, seed, g);
    if (last && !last.res) out.sideAsk = last;
    void host;
  }
  if (seed.at && M.side && Object.values(M.side).includes(seed.at)) {
    /* side-gate seeds raise it through reconcile */
  }
  steps.forEach((s, k) => {
    if (k < reached && !done.has(s.id)) done.add(s.id);
  });
  if (out.fixing && out.backTo) {
    for (const s of steps) {
      const i = steps.findIndex((x) => x.id === out.backTo);
      if (steps.indexOf(s) >= i) done.delete(s.id);
    }
  }
  out.cur = steps.find((s) => !done.has(s.id)) ?? null;
  // a workflow with no steps cannot finish an item by itself: only the store's own finished state does
  out.merged = steps.length === 0 ? seed.at === "merged" : !out.cur;
  return out;
}
/** The first gate after the item's current step, as an ask (the work in between is finished). */
export function nextGateAsk(w: Domain, pid: string, seed: ItemSeed): Ask | null {
  const M = modelFor(w, pid);
  const st = stateOf(w, pid, M, seed);
  if (st.blocked || st.merged || !st.cur) return null;
  const from = st.steps.indexOf(st.cur);
  const g = st.steps.slice(from).find((s) => isGate(s.node));
  if (!g || get(w, idOf(w, pid, seed, g.id))) return null;
  return mkAsk(w, pid, M, seed, g);
}
/** Asks that should exist but do not yet: an item waiting at a gate, or a side gate it was seeded at. Pure; the caller adds them. */
export function missingAsks(w: Domain): Ask[] {
  const out: Ask[] = [];
  for (const pid of w.standIn.projectMeta.map((p) => p.id)) {
    const M = modelFor(w, pid);
    for (const seed of seedsOf(w, pid)) {
      const st = stateOf(w, pid, M, seed);
      if (st.blocked || st.merged || !st.cur) continue;
      const side = Object.entries(M.side).find(([, g]) => g === seed.at);
      if (side && !rounds(w, pid, seed, seed.at).last) {
        out.push(mkAsk(w, pid, M, seed, { id: seed.at, node: M.f.nodes[seed.at], idx: 0 }));
        continue;
      }
      if (st.fixing || st.sideAsk) continue;
      if (seed.at === "queued") continue;
      if (isGate(st.cur.node) && !get(w, idOf(w, pid, seed, st.cur.id)) && seed.at !== "queued") {
        const seeded = M.body.findIndex((s) => s.id === seed.at) >= 0 || seed.at === "merged" || seed.at === "ask-row";
        if (seeded || st.done.size) out.push(mkAsk(w, pid, M, seed, st.cur));
      }
    }
  }
  return out.filter((a, i) => !get(w, a.id) && out.findIndex((b) => b.id === a.id) === i);
}
export function dependentsOf(w: Domain, a: Ask): ItemSeed[] {
  if (!a.project || !projectOf(w, a.project)) return [];
  return seedsOf(w, a.project).filter((t) => t.dep === a.ticket);
}
export const askForRound = (w: Domain, a: Ask, round: number): Ask | null => {
  if (!a.project || !a.step || !a.ticket) return null;
  const pid = a.project;
  const seed = itemOf(w, pid, a.ticket);
  const M = modelFor(w, pid);
  const s = M.body.find((x) => x.id === a.step);
  return seed && s ? mkAsk(w, pid, M, seed, s, round) : null;
};

/* ---------- Board ---------- */
export type CellState = "done" | "working" | "needs" | "waiting" | "future" | "held";
export interface Cell {
  state: CellState;
  text: string;
  ask?: string;
}
export interface Col {
  id: string;
  label: string;
  group: string;
}
export interface Ticket {
  id: string;
  title: string;
  /** Why the planner holds this ticket, when it does. */
  hold?: string;
  flags: Flags;
  dep?: string;
  cells: Record<string, Cell>;
  group: string;
  chatId?: string;
}
export interface Stage {
  id: string;
  name: string;
  state: "done" | "active" | "future";
  count: string;
}
const fill = (t: string | undefined, seed: ItemSeed, fb: string) => (t ?? fb).replace("{pr}", String(seed.pr ?? 480));
const realBoards = new WeakMap<object, WeakMap<WfFile, { cols: Col[]; tickets: Ticket[] }>>();
export function ticketsOf(w: Domain, pid: string): { cols: Col[]; tickets: Ticket[] } {
  const M = modelFor(w, pid);
  const cols = columnsOf(M);
  if (w.source === "next") {
    const snapshot = w.core.projects[pid];
    const cached = snapshot && realBoards.get(snapshot)?.get(M.f);
    if (cached) return cached;
    const runs = new Map<string, (typeof snapshot.runs)[number]>();
    for (const run of snapshot?.runs ?? []) {
      if (!run.ticketId) continue;
      const current = runs.get(run.ticketId);
      if (!current || (run.startedAt ?? "") > (current.startedAt ?? "")) runs.set(run.ticketId, run);
    }
    const executions = new Map<string, Map<string, (typeof snapshot.nodeExecutions)[number]>>();
    for (const execution of snapshot?.nodeExecutions ?? []) {
      let byNode = executions.get(execution.runId);
      if (!byNode) executions.set(execution.runId, byNode = new Map());
      const previous = byNode.get(execution.nodeId);
      if (!previous || execution.visit > previous.visit) byNode.set(execution.nodeId, execution);
    }
    const asks = new Map<string, (typeof snapshot.asks)[number]>();
    for (const ask of snapshot?.asks ?? []) if (!ask.resolution && ask.ticketId && ask.nodeId) asks.set(`${ask.ticketId}\0${ask.nodeId}`, ask);
    const sessions = new Map<string, string>();
    for (const session of snapshot?.chatSessions ?? []) {
      if (!sessions.has(session.runId) || session.chatKey === "ticket") sessions.set(session.runId, session.chatId);
    }
    const dependencies = new Map((snapshot?.dependencies ?? []).map((entry) => [entry.ticketId, entry.dependsOnTicketId]));
    const columnIds = new Set(cols.map((col) => col.id));
    const tickets = (snapshot?.tickets ?? []).map((ticket): Ticket => {
      const run = runs.get(ticket.id);
      const byNode = run && executions.get(run.id);
      const cells: Record<string, Cell> = {};
      for (const col of cols) {
        const execution = byNode?.get(col.id);
        const ask = asks.get(`${ticket.id}\0${col.id}`);
        if (ticket.status === "skipped" && col.id === cols[0]?.id) cells[col.id] = { state: "future", text: `Skipped · ${ticket.skipReason ?? "Prerequisite failed"}` };
        else if (ask) cells[col.id] = { state: "needs", text: ask.title, ask: ask.id };
        else if (execution) {
          const state = execution.state === "done" || execution.state === "completed" || execution.state === "auto" ? "done"
            : execution.state === "running" ? "working" : execution.state === "waiting" || execution.state === "stopped" ? "waiting" : "future";
          cells[col.id] = { state, text: execution.state === "stopped" ? "Stopped" : execution.state };
        } else cells[col.id] = { state: "future", text: "—" };
      }
      const group = ticket.status === "done" ? "merged" : ticket.nodeId && columnIds.has(ticket.nodeId) ? ticket.nodeId : "queued";
      return { id: ticket.id, title: ticket.title, hold: ticket.hold?.reason, flags: Object.fromEntries((ticket.flags ?? []).map((flag) => [flag, true])), dep: dependencies.get(ticket.id), cells, group, chatId: run ? sessions.get(run.id) : undefined };
    });
    const result = { cols: cols.map((col) => ({ id: col.id, label: col.node.board!.col, group: col.node.board!.group ?? col.node.board!.col })), tickets };
    if (snapshot) {
      let byWorkflow = realBoards.get(snapshot);
      if (!byWorkflow) realBoards.set(snapshot, byWorkflow = new WeakMap());
      byWorkflow.set(M.f, result);
    }
    return result;
  }
  const memo: Record<string, ItemState> = {};
  const tickets = seedsOf(w, pid).map((seed): Ticket => {
    const st = stateOf(w, pid, M, seed, memo);
    const cells: Record<string, Cell> = {};
    const idxs0 = (id: string) => M.body.findIndex((s) => s.id === id);
    const curIdx0 = st.cur ? idxs0(st.cur.id) : 99;
    const nextCol = cols.find((c) => idxs0(c.id) >= curIdx0);
    const notStarted = w.source === "next" && seed.at === "queued";
    cols.forEach((c) => {
      const b = c.node.board!;
      if (notStarted && !st.blocked) {
        cells[c.id] = { state: "future", text: "—" };
        return;
      }
      if (!st.steps.some((s) => s.id === c.id)) {
        cells[c.id] = { state: "future", text: "—" };
        return;
      }
      if (st.blocked) {
        cells[c.id] =
          c.id === cols.find((x) => st.steps.some((q) => q.id === x.id))?.id
            ? { state: "waiting", text: `Waits for ${seed.dep}` }
            : { state: "future", text: "—" };
        return;
      }
      if (st.done.has(c.id)) {
        cells[c.id] = { state: "done", text: fill(b.done, seed, "Done") };
        return;
      }
      if (st.cur?.id === c.id) {
        if (isGate(c.node)) {
          const a = rounds(w, pid, seed, c.id).last;
          cells[c.id] =
            a && !a.res
              ? { state: "needs", text: b.need ?? `${c.node.short ?? c.node.title}?`, ask: a.id }
              : a?.res
                ? { state: "held", text: "On hold" }
                : { state: "waiting", text: "Waiting" };
          return;
        }
        if (st.sideAsk) {
          cells[c.id] = { state: "needs", text: "Needs an answer", ask: st.sideAsk.id };
          return;
        }
        cells[c.id] = {
          state: "working",
          text: st.fixing
            ? `Fixing ${w.standIn.decisions.find((a) => a.project === pid && a.ticket === seed.id && a.res?.key === "changes" && a.reviewComments)?.reviewComments?.length ?? ""} comments (round ${st.fixing} of 3)`.replace(
                "Fixing  comments",
                "Fixing comments",
              )
            : (b.work ?? "Working"),
        };
        return;
      }
      cells[c.id] =
        !st.merged && !st.blocked && nextCol?.id === c.id && !isGate(c.node)
          ? { state: "working", text: c.node.board!.work ?? "Working" }
          : { state: "future", text: "—" };
    });
    const idxs = (id: string) => M.body.findIndex((s) => s.id === id);
    const curIdx = st.cur ? idxs(st.cur.id) : 99;
    const col = cols.find((c) => idxs(c.id) >= curIdx);
    // with no steps to place an item on, an unfinished item is not merged
    const group = st.merged ? "merged" : st.blocked || notStarted ? "queued" : (col?.id ?? (st.steps.length === 0 ? "queued" : "merged"));
    return { id: seed.id, title: seed.title, hold: seed.hold, flags: seed.flags ?? {}, dep: seed.at === "queued" ? seed.dep : undefined, cells, group };
  });
  return { cols: cols.map((c) => ({ id: c.id, label: c.node.board!.col, group: c.node.board!.group ?? c.node.board!.col })), tickets };
}
export interface Project {
  pid: string;
  name: string;
  model: Model;
  source: Source;
  cols: Col[];
  groups: { id: string; label: string }[];
  stages: Stage[];
  tickets: Ticket[];
  need: number;
  merged: number;
  total: number;
  designDone: number;
  designTotal: number;
  planned: boolean;
  started: boolean;
}
const realStageCache = new WeakMap<object, WeakMap<WfFile, Stage[]>>();
/** Stages reflect only stored parent-run executions and ticket states. */
function realStages(w: Domain, pid: string, model: Model): Stage[] {
  const snapshot = w.core.projects[pid];
  if (!snapshot) return [];
  const cached = realStageCache.get(snapshot)?.get(model.f);
  if (cached) return cached;
  let parent: (typeof snapshot.runs)[number] | undefined;
  for (const run of snapshot.runs) if (!run.ticketId && (!parent || (run.startedAt ?? "") > (parent.startedAt ?? ""))) parent = run;
  const executions = new Map<string, (typeof snapshot.nodeExecutions)[number]>();
  for (const execution of snapshot.nodeExecutions) {
    if (execution.runId !== parent?.id) continue;
    const previous = executions.get(execution.nodeId);
    if (!previous || execution.visit > previous.visit) executions.set(execution.nodeId, execution);
  }
  const stage = (step: Step, id: string): Stage => {
    const value = executions.get(step.id)?.state;
    const done = value === "done" || value === "completed" || value === "auto";
    const active = value === "running" || value === "waiting";
    return { id, name: step.node.short ?? step.node.title, state: done ? "done" : active ? "active" : "future", count: value ? value[0].toUpperCase() + value.slice(1) : "Not started" };
  };
  const done = snapshot.tickets.filter((ticket) => ticket.status === "done").length;
  const working = snapshot.tickets.some((ticket) => ticket.status === "running" || ticket.status === "waiting");
  const stages: Stage[] = [
    ...model.pre.map((step, index) => stage(step, index === 0 ? "plan" : `pre-${step.id}`)),
    ...(model.fan ? [{ id: "tickets", name: model.fan.node.title, state: (snapshot.tickets.length > 0 && done === snapshot.tickets.length ? "done" : working ? "active" : "future") as Stage["state"], count: `${done} of ${snapshot.tickets.length} done` }] : []),
    ...model.post.map((step) => stage(step, `post-${step.id}`)),
  ];
  let byWorkflow = realStageCache.get(snapshot);
  if (!byWorkflow) realStageCache.set(snapshot, byWorkflow = new WeakMap());
  byWorkflow.set(model.f, stages);
  return stages;
}
export function project(w: Domain, pid: string): Project {
  const info = metaOf(w, pid);
  const M = modelFor(w, pid);
  const { cols, tickets } = ticketsOf(w, pid);
  const merged = tickets.filter((t) => t.group === "merged").length;
  const gated = M.body.find((s) => s.node.when);
  const flag = gated?.node.when?.flag;
  const gateCol = M.body.find((s) => s.node.when && s.node.board);
  const withFlag = tickets.filter((t) => flag && t.flags[flag]);
  const designDone = gateCol ? withFlag.filter((t) => t.cells[gateCol.id]?.state === "done").length : 0;
  const need = w.standIn.decisions.filter((a) => !a.res && a.project === pid).length;
  const hasPre = M.pre.length > 0;
  const planned = !hasPre || !!info.planned;
  const started = !!info.started;
  const fanName = M.fan?.node.title ?? "Items";
  const stages: Stage[] = w.source === "next" ? realStages(w, pid, M) : [
    ...(hasPre
      ? [
          {
            id: "plan",
            name: M.pre[0].node.short ?? M.pre[0].node.title,
            state: (planned ? "done" : started ? "active" : "future") as Stage["state"],
            count: planned ? "Approved" : started ? "In progress" : "Not started",
          },
        ]
      : []),
    ...(gateCol && flag
      ? [
          {
            id: "design",
            name: gateCol.node.board!.col,
            state: (!planned ? "future" : designDone === withFlag.length && withFlag.length ? "done" : "active") as Stage["state"],
            count: planned ? `${designDone} of ${withFlag.length} done` : "—",
          },
        ]
      : []),
    { id: "tickets", name: fanName, state: planned ? "active" : "future", count: planned ? `${merged} of ${tickets.length} merged` : "—" },
    ...M.post.map((s) => ({
      id: `post-${s.id}`,
      name: s.node.short ?? s.node.title,
      state: "future" as const,
      count: "After every item is merged",
    })),
    { id: "done", name: "Done", state: "future", count: "Everything merged" },
  ];
  const groups = [
    ...[...cols].reverse().map((c) => ({ id: c.id, label: c.group })),
    { id: "queued", label: w.source === "next" ? "Not started" : "Waiting" },
    { id: "merged", label: w.source === "next" ? "Done" : "Merged" },
  ];
  return {
    pid,
    name: info.name,
    model: M,
    source: sourceFor(w, pid),
    cols,
    groups,
    stages,
    tickets,
    need,
    merged,
    total: tickets.length,
    designDone,
    designTotal: withFlag.length,
    planned,
    started,
  };
}
export const groupLabel = (p: Project, id: string) => p.groups.find((g) => g.id === id)?.label ?? id;

/** After the workflow is edited, the open asks of generated items follow the new file: their title and what their evidence shows. */
export function refreshedAsks(w: Domain): { id: string; title: string; inputs: string[] }[] {
  const out: { id: string; title: string; inputs: string[] }[] = [];
  for (const a of w.standIn.decisions) {
    if (a.res || !a.project || !a.step || !a.ticket || !projectOf(w, a.project)) continue;
    const seed = itemOf(w, a.project, a.ticket);
    if (!seed || a.id !== askId(w, a.project, a.ticket, a.step, a.round ?? 1)) continue;
    const M = modelFor(w, a.project);
    const s = M.body.find((x) => x.id === a.step) ?? (M.f.nodes[a.step] ? { id: a.step, node: M.f.nodes[a.step], idx: 0 } : undefined);
    if (!s) continue;
    const f = mkAsk(w, a.project, M, seed, s, a.round ?? 1);
    if (f.title !== a.title || JSON.stringify(f.inputs) !== JSON.stringify(a.inputs))
      out.push({ id: a.id, title: f.title, inputs: f.inputs ?? [] });
  }
  return out;
}
