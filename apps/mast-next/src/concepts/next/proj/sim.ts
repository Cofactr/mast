import type { Ask, World } from "../../../world";
import { applicable, columnsOf, fileOf, isGate, modelOf, sourceOf, type Flags, type Model, type Source, type Step } from "./model";
import { PRESETS } from "../wf/schema";

/** The mocked state of Mast Next's projects. Every project is a workflow file plus a list of items; Board columns, lanes, asks and evidence all come from the file. Synthetic data. */
export interface ItemSeed {
  id: string;
  title: string;
  /** A step id, 'merged', or 'queued' (waits for `dep`). */ at: string;
  flags?: Flags;
  dep?: string;
  pr?: number;
  /** Explicit ask ids for steps whose ask already exists in the world. */ ask?: Record<string, string>;
  /** Text and answers for a side gate (a row ask). */ q?: string;
  opts?: { key: string; label: string }[];
}
export interface ProjDef {
  id: string;
  name: string;
  /** The workflow document and the preset it is copied from. */ doc: string;
  preset: string;
  idp: string;
  /** A name for the lane when a project has no Linear ID. */ items: (w: World) => ItemSeed[];
}
const m = (id: string, title: string, flags?: Flags, pr?: number): ItemSeed => ({ id, title, at: "merged", flags, pr });
export const WAREHOUSE: ItemSeed[] = [
  m("ENG-4086", "Bin label printer settings"),
  m("ENG-4087", "Cycle count export"),
  m("ENG-4088", "Receiving dock scan flow", { ui: true }),
  m("ENG-4089", "Pick list sorting"),
  m("ENG-4090", "Putaway suggestions"),
  m("ENG-4091", "Lot expiry badges", { ui: true }),
  m("ENG-4092", "Kit shortage banner", { ui: true }),
  m("ENG-4093", "Shipping label retry"),
  m("ENG-4094", "Pallet builder"),
  m("ENG-4095", "Returns inspection form", { ui: true }),
  m("ENG-4096", "Scanner timeout fix"),
  m("ENG-4097", "Location search"),
  m("ENG-4098", "Carrier cutoff timer"),
  m("ENG-4099", "Dashboard data feed", undefined, 479),
  { id: "ENG-4101", title: "Critical alerts tile", at: "ask-pr", flags: { ui: true }, pr: 482 },
  { id: "ENG-4102", title: "Stock-out banner", at: "ask-row", flags: { ui: true }, q: "show stock-out as cases or each?" },
  { id: "ENG-4103", title: "Dock schedule widget", at: "choose-design", flags: { ui: true }, pr: 483 },
  { id: "ENG-4104", title: "Low-stock list", at: "queued", dep: "ENG-4101" },
  { id: "ENG-4105", title: "Overdue pick alert", at: "ask-pr", flags: { ui: true }, pr: 484 },
  { id: "ENG-4106", title: "Backorder summary", at: "ask-pr", pr: 485 },
  { id: "ENG-4107", title: "Zone capacity gauge", at: "ask-pr", flags: { ui: true }, pr: 486 },
  { id: "ENG-4108", title: "Hold reason column", at: "ask-pr", pr: 487 },
  { id: "ENG-4109", title: "Printer offline tile", at: "review", flags: { ui: true }, pr: 488 },
  { id: "ENG-4110", title: "Shift handoff note", at: "review", pr: 489 },
  { id: "ENG-4111", title: "Cycle count variance", at: "ready", pr: 490 },
  { id: "ENG-4112", title: "Carrier delay chip", at: "ready", flags: { ui: true }, pr: 491 },
  {
    id: "ENG-4113",
    title: "Dock door status",
    at: "ask-row",
    flags: { ui: true },
    q: "which door numbering does the sheet use?",
    opts: [
      { key: "one", label: "Starts at 1" },
      { key: "zero", label: "Starts at 0" },
    ],
  },
  { id: "ENG-4114", title: "Receiving queue age", at: "implement" },
  { id: "ENG-4115", title: "Dashboard layout presets", at: "queued", dep: "ENG-4101" },
  { id: "ENG-4116", title: "Mobile view", at: "queued", dep: "ENG-4103" },
];
export const QUOTES: ItemSeed[] = [
  { id: "QTE-11", title: "Quote email parser", at: "implement" },
  { id: "QTE-12", title: "Supplier match rules", at: "implement" },
  { id: "QTE-13", title: "Price break table", at: "implement", flags: { ui: true } },
  { id: "QTE-14", title: "Duplicate quote check", at: "queued", dep: "QTE-11" },
  { id: "QTE-15", title: "Quote review screen", at: "queued", dep: "QTE-13", flags: { ui: true } },
  { id: "QTE-16", title: "Weekly import report", at: "queued", dep: "QTE-12" },
];
export const PORTAL: ItemSeed[] = [
  m("#204", "Add supplier contact form", undefined, 81),
  m("#205", "Fix quote export header", undefined, 82),
  m("#206", "Paginate supplier list", undefined, 83),
  m("#207", "Escape CSV fields", undefined, 84),
  m("#208", "Show last login", undefined, 85),
  { id: "#209", title: "Quote status filter", at: "ci", pr: 86 },
  { id: "#210", title: "Bulk archive suppliers", at: "ci", pr: 87 },
  { id: "#211", title: "Supplier notes field", at: "review-branch" },
  { id: "#212", title: "Currency on quote lines", at: "review-branch" },
  { id: "#213", title: "Quote PDF preview", at: "review-branch" },
  { id: "#214", title: "Rate limit login", at: "ready", pr: 91 },
  { id: "#215", title: "Audit log export", at: "implement" },
  { id: "#216", title: "Dark mode table", at: "implement" },
  { id: "#217", title: "Email digest", at: "queued", dep: "#214" },
];
export const MAST: ItemSeed[] = [
  { id: "d6-display-tools", title: "D6 display tools", at: "work" },
  { id: "docs-sweep", title: "Docs sweep", at: "ready", ask: { ready: "q-merge-docs" } },
  { id: "fix-slash-focus", title: "Fix slash focus", at: "ready", ask: { ready: "q-mast-merge-2" } },
  m("status-line-copy", "Status line copy"),
  m("tabs-pin", "Pinned tabs"),
  m("map-spacing", "Map spacing"),
  m("inbox-groups", "Inbox groups"),
];
export const PROJECTS: Record<string, ProjDef> = {
  warehouse: {
    id: "warehouse",
    name: "Warehouse dashboard display critical info",
    doc: "cofactr-project",
    preset: "cofactr-project",
    idp: "warehouse",
    items: () => WAREHOUSE,
  },
  quotes: {
    id: "quotes",
    name: "Supplier quote import",
    doc: "cofactr-quotes",
    preset: "cofactr-project",
    idp: "quotes",
    items: (w) => (w.proj?.quotes?.planned ? QUOTES : []),
  },
  portal: { id: "portal", name: "Supplier portal", doc: "github-issues", preset: "github-issues", idp: "portal", items: () => PORTAL },
  mast: { id: "mast", name: "Mast Dev", doc: "mast-dev", preset: "mast-dev", idp: "mast", items: () => MAST },
};
export const PROJECT_INFO = PROJECTS;
export const modelFor = (pid: string): Model => modelOf(fileOf(PROJECTS[pid].doc, PROJECTS[pid].preset));
export const sourceFor = (pid: string): Source => sourceOf(fileOf(PROJECTS[pid].doc, PROJECTS[pid].preset));
const presetModel = (pid: string) => modelOf(PRESETS.find((p) => p.id === PROJECTS[pid].preset)!.file);

/* ---------- ids and asks ---------- */
const n3 = (id: string) => {
  const d = /(\d+)$/.exec(id);
  return d ? d[1].slice(-3).replace(/^0+(?=\d)/, "") : id.toLowerCase().replace(/[^a-z0-9]+/g, "-");
};
export const askId = (pid: string, item: string, step: string, round = 1) =>
  `q-${PROJECTS[pid].idp}-${step}-${n3(item)}${round > 1 ? `-${round}` : ""}`;
const get = (w: World, id: string) => w.asks.find((a) => a.id === id);
const idOf = (pid: string, seed: ItemSeed, step: string, round = 1) =>
  (round === 1 && seed.ask?.[step]) || askId(pid, seed.id, step, round);
export const seedsOf = (w: World, pid: string) => PROJECTS[pid].items(w);
export const itemOf = (w: World, pid: string, id: string) => (PROJECTS[pid] ? seedsOf(w, pid).find((s) => s.id === id) : undefined);
const resolveInputs = (M: Model, step: Step) =>
  (step.node.inputs ?? []).map((i) => (i === "work" ? (M.body.slice(0, step.idx).some((s) => s.node.makes) ? "pr" : "branch") : i));
const opt = (key: string, label: string, primary?: boolean) => ({ key, label, ...(primary ? { primary: true } : {}) });
/** The ask a gate raises for an item. Its kind, buttons and evidence follow the gate type and its inputs, not the step name. */
export function mkAsk(pid: string, M: Model, seed: ItemSeed, step: Step, round = 1): Ask {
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
    id: idOf(pid, seed, step.id, round),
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
function seedDone(pid: string, seed: ItemSeed): Set<string> {
  const M0 = presetModel(pid);
  const steps = applicable(M0.body, seed.flags);
  if (seed.at === "merged") return new Set(steps.map((s) => s.id));
  if (seed.at === "queued") return new Set();
  const host = M0.body.find((s) => s.id === seed.at) ? seed.at : Object.entries(M0.side).find(([, g]) => g === seed.at)?.[0];
  const i = steps.findIndex((s) => s.id === host);
  return new Set(i < 0 ? [] : steps.slice(0, i).map((s) => s.id));
}
const rounds = (w: World, pid: string, seed: ItemSeed, step: string) => {
  let r = 1;
  let last: Ask | undefined;
  while (get(w, idOf(pid, seed, step, r))) {
    last = get(w, idOf(pid, seed, step, r));
    r++;
  }
  return { r: r - 1, last };
};
export function stateOf(w: World, pid: string, M: Model, seed: ItemSeed, memo: Record<string, ItemState> = {}): ItemState {
  if (memo[seed.id]) return memo[seed.id];
  const steps = applicable(M.body, seed.flags);
  const done = seedDone(pid, seed);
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
  out.merged = !out.cur;
  return out;
}
/** The first gate after the item's current step, as an ask (the work in between is finished). */
export function nextGateAsk(w: World, pid: string, seed: ItemSeed): Ask | null {
  const M = modelFor(pid);
  const st = stateOf(w, pid, M, seed);
  if (st.blocked || st.merged || !st.cur) return null;
  const from = st.steps.indexOf(st.cur);
  const g = st.steps.slice(from).find((s) => isGate(s.node));
  if (!g || get(w, idOf(pid, seed, g.id))) return null;
  return mkAsk(pid, M, seed, g);
}
/** Asks that should exist but do not yet: an item waiting at a gate, or a side gate it was seeded at. Pure; the caller adds them. */
export function missingAsks(w: World): Ask[] {
  const out: Ask[] = [];
  for (const pid of Object.keys(PROJECTS)) {
    const M = modelFor(pid);
    for (const seed of seedsOf(w, pid)) {
      const st = stateOf(w, pid, M, seed);
      if (st.blocked || st.merged || !st.cur) continue;
      const side = Object.entries(M.side).find(([, g]) => g === seed.at);
      if (side && !rounds(w, pid, seed, seed.at).last) {
        out.push(mkAsk(pid, M, seed, { id: seed.at, node: M.f.nodes[seed.at], idx: 0 }));
        continue;
      }
      if (st.fixing || st.sideAsk) continue;
      if (seed.at === "queued") continue;
      if (isGate(st.cur.node) && !get(w, idOf(pid, seed, st.cur.id)) && seed.at !== "queued") {
        const seeded = M.body.findIndex((s) => s.id === seed.at) >= 0 || seed.at === "merged" || seed.at === "ask-row";
        if (seeded || st.done.size) out.push(mkAsk(pid, M, seed, st.cur));
      }
    }
  }
  return out.filter((a, i) => !get(w, a.id) && out.findIndex((b) => b.id === a.id) === i);
}
export function dependentsOf(w: World, a: Ask): ItemSeed[] {
  if (!a.project || !PROJECTS[a.project]) return [];
  return seedsOf(w, a.project).filter((t) => t.dep === a.ticket);
}
export const askForRound = (w: World, a: Ask, round: number): Ask | null => {
  if (!a.project || !a.step || !a.ticket) return null;
  const pid = a.project;
  const seed = itemOf(w, pid, a.ticket);
  const M = modelFor(pid);
  const s = M.body.find((x) => x.id === a.step);
  return seed && s ? mkAsk(pid, M, seed, s, round) : null;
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
  flags: Flags;
  dep?: string;
  cells: Record<string, Cell>;
  group: string;
}
export interface Stage {
  id: string;
  name: string;
  state: "done" | "active" | "future";
  count: string;
}
const fill = (t: string | undefined, seed: ItemSeed, fb: string) => (t ?? fb).replace("{pr}", String(seed.pr ?? 480));
export function ticketsOf(w: World, pid: string): { cols: Col[]; tickets: Ticket[] } {
  const M = modelFor(pid);
  const cols = columnsOf(M);
  const memo: Record<string, ItemState> = {};
  const tickets = seedsOf(w, pid).map((seed): Ticket => {
    const st = stateOf(w, pid, M, seed, memo);
    const cells: Record<string, Cell> = {};
    const idxs0 = (id: string) => M.body.findIndex((s) => s.id === id);
    const curIdx0 = st.cur ? idxs0(st.cur.id) : 99;
    const nextCol = cols.find((c) => idxs0(c.id) >= curIdx0);
    cols.forEach((c) => {
      const b = c.node.board!;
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
            ? `Fixing ${w.asks.find((a) => a.project === pid && a.ticket === seed.id && a.res?.key === "changes" && a.reviewComments)?.reviewComments?.length ?? ""} comments (round ${st.fixing} of 3)`.replace(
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
    const group = st.merged ? "merged" : st.blocked ? "queued" : (col?.id ?? "merged");
    return { id: seed.id, title: seed.title, flags: seed.flags ?? {}, dep: seed.at === "queued" ? seed.dep : undefined, cells, group };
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
export function project(w: World, pid = "warehouse"): Project {
  const info = PROJECTS[pid];
  const M = modelFor(pid);
  const { cols, tickets } = ticketsOf(w, pid);
  const merged = tickets.filter((t) => t.group === "merged").length;
  const gated = M.body.find((s) => s.node.when);
  const flag = gated?.node.when?.flag;
  const gateCol = M.body.find((s) => s.node.when && s.node.board);
  const withFlag = tickets.filter((t) => flag && t.flags[flag]);
  const designDone = gateCol ? withFlag.filter((t) => t.cells[gateCol.id]?.state === "done").length : 0;
  const need = w.asks.filter((a) => !a.res && a.project === pid).length;
  const hasPre = M.pre.length > 0 && pid !== "mast";
  const planned = !hasPre || pid === "warehouse" || !!w.proj?.[pid]?.planned;
  const started = pid !== "quotes" || !!w.proj?.quotes?.started;
  const fanName = M.fan?.node.title ?? "Items";
  const stages: Stage[] = [
    ...(hasPre
      ? [
          {
            id: "plan",
            name: M.pre[0].node.short ?? M.pre[0].node.title,
            state: (planned ? "done" : "active") as Stage["state"],
            count: planned ? "Approved" : "In progress",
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
    { id: "queued", label: "Waiting" },
    { id: "merged", label: "Merged" },
  ];
  return {
    pid,
    name: info.name,
    model: M,
    source: sourceFor(pid),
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
export function refreshedAsks(w: World): { id: string; title: string; inputs: string[] }[] {
  const out: { id: string; title: string; inputs: string[] }[] = [];
  for (const a of w.asks) {
    if (a.res || !a.project || !a.step || !a.ticket || !PROJECTS[a.project]) continue;
    const seed = itemOf(w, a.project, a.ticket);
    if (!seed || a.id !== askId(a.project, a.ticket, a.step, a.round ?? 1)) continue;
    const M = modelFor(a.project);
    const s = M.body.find((x) => x.id === a.step) ?? (M.f.nodes[a.step] ? { id: a.step, node: M.f.nodes[a.step], idx: 0 } : undefined);
    if (!s) continue;
    const f = mkAsk(a.project, M, seed, s, a.round ?? 1);
    if (f.title !== a.title || JSON.stringify(f.inputs) !== JSON.stringify(a.inputs))
      out.push({ id: a.id, title: f.title, inputs: f.inputs ?? [] });
  }
  return out;
}
