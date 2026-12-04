import { useSyncExternalStore } from "react";
import { store, type Ask } from "../../../world";
import { ixGroups } from "../inboxui";
import { modelOf, setBodyOrder, isGate } from "../proj/model";
import { PROJECTS } from "../proj/sim";
import { extraHooks, later } from "../scale/seed";
import { outcomesOf, PRESETS, serialize, type WfFile } from "../wf/schema";
import { getWf, wf } from "../wf/store";

/** The workflow library of a space: the workflows, their versions, which projects use them, triggers, and the small per-project changes against a workflow. Synthetic data. */
export type Space = "northwind" | "mast";
export const SPACE_NAME: Record<Space, string> = { northwind: "Northwind", mast: "Mast" };
export const SPACE_RULES: Record<Space, string[]> = {
  northwind: [
    "Write Linear docs in the Northwind format: Human Doc, Planning Specification, plan and decision sheet.",
    "Never approve on my behalf. Every approval stays open for me.",
    "Follow the talk-to-me rules in everything you write.",
  ],
  mast: [
    "Work in a worktree and leave target folders for the coordinator to delete.",
    "Never approve on my behalf. Every approval stays open for me.",
  ],
};
export interface LibWf {
  id: string;
  space: Space;
  name: string;
  label: string;
  from: string;
  preset: string;
  skills: string[];
  changed: string;
  usedExtra: string[];
  /** The workflow's first version number in this library. */ first: number;
}
export const LIBS: LibWf[] = [
  {
    id: "project",
    space: "northwind",
    name: "Project",
    label: "Northwind project",
    from: "a Linear project",
    preset: "northwind-project",
    skills: ["project-planner", "implement-ticket", "code-review"],
    changed: "2 days ago",
    usedExtra: ["Returns portal", "Carrier API"],
    first: 3,
  },
  {
    id: "one-off-ticket",
    space: "northwind",
    name: "One-off ticket",
    label: "One-off ticket",
    from: "a Linear ticket",
    preset: "one-off-ticket",
    skills: ["ticket-planner", "implement-ticket"],
    changed: "3 weeks ago",
    usedExtra: [],
    first: 1,
  },
  {
    id: "question",
    space: "northwind",
    name: "Question",
    label: "Question",
    from: "a question you type",
    preset: "question",
    skills: [],
    changed: "2 months ago",
    usedExtra: [],
    first: 1,
  },
  {
    id: "review-pr",
    space: "northwind",
    name: "Review someone’s PR",
    label: "Review someone’s PR",
    from: "a GitHub review request",
    preset: "review-pr",
    skills: ["review-pr", "code-review"],
    changed: "last week",
    usedExtra: [],
    first: 1,
  },
  {
    id: "bug",
    space: "northwind",
    name: "Bug",
    label: "Bug",
    from: "a Linear bug",
    preset: "bug",
    skills: [],
    changed: "5 weeks ago",
    usedExtra: [],
    first: 1,
  },
  {
    id: "weekly-update",
    space: "northwind",
    name: "Weekly update",
    label: "Weekly update",
    from: "a schedule",
    preset: "weekly-update",
    skills: ["project-updater"],
    changed: "2 weeks ago",
    usedExtra: [],
    first: 1,
  },
  {
    id: "mast-dev",
    space: "mast",
    name: "Mast Dev",
    label: "Mast Dev",
    from: "your request; the coordinator splits it",
    preset: "mast-dev",
    skills: [],
    changed: "yesterday",
    usedExtra: [],
    first: 1,
  },
  {
    id: "github-issues",
    space: "mast",
    name: "GitHub issues",
    label: "GitHub issues project",
    from: "GitHub issues with a label",
    preset: "github-issues",
    skills: [],
    changed: "4 days ago",
    usedExtra: [],
    first: 1,
  },
];
export const libOf = (id: string) => LIBS.find((l) => l.id === id)!;
const presetFile = (id: string): WfFile => structuredClone(PRESETS.find((p) => p.id === id)!.file);
/** Version 4 of the Northwind project workflow adds a CI step before Ready to merge. */
function withCi(f: WfFile): WfFile {
  const g = structuredClone(f);
  g.nodes.ci = {
    kind: "agent",
    title: "Wait for CI",
    short: "CI",
    sub: "build, tests, lint",
    board: { col: "CI", group: "CI running", work: "CI running", done: "CI green" },
    harness: "claude",
    model: "sonnet",
    perm: "auto",
    prompt: "Wait for the CI checks. A failure goes back to the build.",
    outcomes: ["passed", "failed"],
  };
  g.edges = g.edges.filter((e) => !(e.from === "review" && e.on === "approved"));
  g.edges.push(
    { from: "review", on: "approved", to: "ci" },
    { from: "ci", on: "passed", to: "ready" },
    { from: "ci", on: "failed", to: "implement", loop: { cap: 3, onCap: "ready" } },
  );
  return g;
}
const initialFiles = (): Record<string, Record<number, WfFile>> =>
  Object.fromEntries(
    LIBS.map((l): [string, Record<number, WfFile>] => [
      l.id,
      l.id === "project" ? { 3: presetFile(l.preset), 4: withCi(presetFile(l.preset)) } : { 1: presetFile(l.preset) },
    ]),
  );
export interface Trigger {
  id: string;
  wf: string;
  text: string;
  on: boolean;
  title: string;
}
export interface Run {
  id: string;
  wf: string;
  title: string;
}
export interface Dialog {
  open: boolean;
  source: string;
  wf: string;
  title: string;
}
export interface LibState {
  links: Record<string, { wf: string; v: number }>;
  latest: Record<string, number>;
  files: Record<string, Record<number, WfFile>>;
  triggers: Trigger[];
  runs: Run[];
  dialog: Dialog;
  /** A project whose workflow was just changed in the editor: ask "Just this project / Save to the workflow". */ prompt: string | null;
  /** The library workflow being saved: ask "New work only / also upgrade running projects". */ savePrompt: string | null;
  upgrade: string | null;
  toast: string | null;
}
export const SOURCES: { id: string; label: string; wf: string; title: string }[] = [
  { id: "linear-project", label: "A Linear project", wf: "project", title: "Returns inspection" },
  { id: "linear-ticket", label: "A Linear ticket", wf: "one-off-ticket", title: "DEP-4150 Dock door label overlap" },
  { id: "github-pr", label: "A GitHub pull request", wf: "review-pr", title: "PR #320 Add retry to label printer (marcus)" },
  { id: "question", label: "A question I type", wf: "question", title: "Which carriers need a cutoff timer?" },
];
const initial = (): LibState => ({
  links: {
    depot: { wf: "project", v: 3 },
    quotes: { wf: "project", v: 3 },
    portal: { wf: "github-issues", v: 1 },
    mast: { wf: "mast-dev", v: 1 },
  },
  latest: Object.fromEntries(LIBS.map((l) => [l.id, l.id === "project" ? 4 : 1])),
  files: initialFiles(),
  triggers: [
    {
      id: "review-pr",
      wf: "review-pr",
      text: "When I’m asked to review on GitHub, start Review someone’s PR",
      on: true,
      title: "PR #318 Rate limit login (priya)",
    },
    { id: "weekly", wf: "weekly-update", text: "Every Friday at 15:00, start Weekly update", on: false, title: "Weekly update, week 49" },
    { id: "bug", wf: "bug", text: "When a Linear bug gets the label “agent”, start Bug", on: false, title: "DEP-4162 Scanner beeps twice" },
  ],
  runs: [],
  dialog: { open: false, source: "linear-ticket", wf: "one-off-ticket", title: SOURCES[1].title },
  prompt: null,
  savePrompt: null,
  upgrade: null,
  toast: null,
});
let st: LibState = initial();
const subs = new Set<() => void>();
const set = (p: Partial<LibState>) => {
  st = { ...st, ...p };
  subs.forEach((f) => f());
};
export const lib = {
  get: () => st,
  use: () =>
    useSyncExternalStore(
      (f) => {
        subs.add(f);
        return () => {
          subs.delete(f);
        };
      },
      () => st,
    ),
  reset() {
    st = initial();
    subs.forEach((f) => f());
  },
  setDialog(d: Partial<Dialog>) {
    set({ dialog: { ...st.dialog, ...d } });
  },
  setPrompt(pid: string | null) {
    set({ prompt: pid });
  },
  setSavePrompt(id: string | null) {
    set({ savePrompt: id });
  },
  setUpgrade(pid: string | null) {
    set({ upgrade: pid });
  },
  clearToast() {
    set({ toast: null });
  },
};
if (typeof window !== "undefined") (window as unknown as { __lib: unknown }).__lib = lib;

/* ---------- differences in plain words ---------- */
const nm = (f: WfFile, id: string) => f.nodes[id].short ?? f.nodes[id].title;
export function diffWords(a: WfFile, b: WfFile): string[] {
  const out: string[] = [];
  const A = modelOf(a).body.map((s) => s.id),
    B = modelOf(b).body.map((s) => s.id);
  B.forEach((id, i) => {
    if (!a.nodes[id]) out.push(`Adds the step “${nm(b, id)}”${i > 0 ? ` after “${nm(b, B[i - 1])}”` : ""}`);
  });
  A.forEach((id) => {
    if (!b.nodes[id]) out.push(`Removes the step “${nm(a, id)}”`);
  });
  const cb = B.filter((id) => A.includes(id)),
    ca = A.filter((id) => B.includes(id));
  if (cb.join() !== ca.join()) {
    let mv = cb[0],
      best = -1;
    cb.forEach((id, i) => {
      const d = Math.abs(i - ca.indexOf(id));
      if (d > best) {
        best = d;
        mv = id;
      }
    });
    const i = cb.indexOf(mv);
    out.push(i < ca.indexOf(mv) ? `Moves “${nm(b, mv)}” before “${nm(b, cb[i + 1])}”` : `Moves “${nm(b, mv)}” after “${nm(b, cb[i - 1])}”`);
  }
  for (const id of cb) {
    if (nm(a, id) !== nm(b, id)) out.push(`Renames “${nm(a, id)}” to “${nm(b, id)}”`);
    if (a.nodes[id].board && b.nodes[id].board && a.nodes[id].board!.col !== b.nodes[id].board!.col)
      out.push(`Renames the Board column “${a.nodes[id].board!.col}” to “${b.nodes[id].board!.col}”`);
  }
  return out;
}
/** A project's changes: how its workflow file differs from the version it is on. */
export function changesOf(pid: string): string[] {
  const l = st.links[pid];
  if (!l) return [];
  const base = st.files[l.wf]?.[l.v];
  const cur = getWf().docs[PROJECTS[pid]?.doc]?.good;
  return base && cur ? diffWords(base, cur) : [];
}
export const baseOf = (pid: string) => st.files[st.links[pid].wf][st.links[pid].v];
/** Upgrading keeps a project's own changes: its step order and its renamed steps carry over to the new version. */
export function reapply(oldBase: WfFile, cur: WfFile, next: WfFile): WfFile {
  const f = structuredClone(next);
  const O = modelOf(oldBase).body.map((s) => s.id),
    C = modelOf(cur).body.map((s) => s.id),
    N = modelOf(f).body.map((s) => s.id);
  const common = C.filter((id) => N.includes(id));
  if (common.join() !== O.filter((id) => common.includes(id)).join()) {
    let k = 0;
    setBodyOrder(
      f,
      N.map((id) => (common.includes(id) ? common[k++] : id)),
    );
  }
  for (const id of Object.keys(cur.nodes)) {
    const o = oldBase.nodes[id],
      c = cur.nodes[id],
      n = f.nodes[id];
    if (!o || !n) continue;
    if (c.title !== o.title) n.title = c.title;
    if (c.short !== o.short) n.short = c.short;
    if (c.board && o.board && c.board.col !== o.board.col && n.board) n.board = { ...n.board, col: c.board.col };
  }
  return f;
}
export const usedBy = (id: string): string[] => [
  ...Object.entries(st.links)
    .filter(([, l]) => l.wf === id)
    .map(([pid]) => PROJECTS[pid].name.replace(/ display critical info$/, "")),
  ...libOf(id).usedExtra,
];
export const projectLabel = (pid: string) => {
  const l = st.links[pid];
  return l ? libOf(l.wf).label : "";
};
const project = (pid: string) => PROJECTS[pid];
export function upgradeProject(pid: string) {
  const l = st.links[pid];
  if (!l) return;
  const to = st.latest[l.wf];
  if (to === l.v) return;
  const cur = getWf().docs[project(pid).doc]?.good;
  const old = st.files[l.wf][l.v];
  const next = st.files[l.wf][to];
  const file = cur ? reapply(old, cur, next) : structuredClone(next);
  file.name = project(pid).doc;
  wf.setText(project(pid).doc, serialize(file));
  set({
    links: { ...st.links, [pid]: { wf: l.wf, v: to } },
    upgrade: null,
    toast: `${project(pid).name.replace(/ display critical info$/, "")} is now on ${libOf(l.wf).label} v${to}.`,
  });
}
/** Save a changed workflow as the next version. `alsoUpgrade` moves running projects to it. */
export function saveVersion(wfId: string, file: WfFile, alsoUpgrade: boolean, only?: string) {
  const v = st.latest[wfId] + 1;
  const f = structuredClone(file);
  f.name = libOf(wfId).preset;
  set({
    files: { ...st.files, [wfId]: { ...st.files[wfId], [v]: f } },
    latest: { ...st.latest, [wfId]: v },
    savePrompt: null,
    prompt: null,
    toast: `Saved as ${libOf(wfId).label} v${v}.`,
  });
  if (only) {
    const old = st.links[only];
    set({ links: { ...st.links, [only]: { wf: old.wf, v } } });
  }
  if (alsoUpgrade) for (const [pid, l] of Object.entries(st.links)) if (l.wf === wfId && l.v !== v && pid !== only) upgradeProject(pid);
}
export const libDocName = (id: string) => `lib-${id}`;
/** The editable copy of a library workflow (its latest version), created on first use. */
export function ensureLibDoc(id: string): string {
  const nmd = libDocName(id);
  if (!getWf().docs[nmd]) {
    const f = structuredClone(st.files[id][st.latest[id]]);
    f.name = nmd;
    wf.createQuiet(libOf(id).preset, nmd);
    wf.setText(nmd, serialize(f));
  }
  return nmd;
}

/* ---------- runs, triggers, and starting new work ---------- */
const flow = (f: WfFile): string[] => {
  const out: string[] = [];
  let cur: string | undefined = f.start;
  while (cur && f.nodes[cur] && f.nodes[cur].kind !== "end" && !out.includes(cur)) {
    out.push(cur);
    const from: string = cur;
    const on: string = outcomesOf(f.nodes[from])[0];
    cur = f.edges.find((e) => e.from === from && e.on === on && !e.loop)?.to;
  }
  return out;
};
function runAsk(run: Run, f: WfFile, stepId: string, n: number): Ask {
  const nd = f.nodes[stepId];
  const tp = nd.tp ?? "approve";
  const idw = run.title.split(" ")[0];
  const hasPr = flow(f)
    .slice(0, flow(f).indexOf(stepId))
    .some((x) => f.nodes[x].makes);
  const inputs = (nd.inputs ?? []).map((i) => (i === "work" ? (hasPr ? "pr" : "branch") : i));
  const noun = run.title.startsWith("PR #")
    ? run.title.split(" ").slice(0, 2).join(" ")
    : hasPr
      ? `PR for ${idw}`
      : `the branch for ${idw}`;
  const title = (nd.ask?.text ?? nd.title).split(". ")[0].replace("<ID>", idw).replace("<PR>", noun);
  const options =
    stepId === "pick-findings"
      ? [{ key: "post", label: "Post 2 findings", primary: true }]
      : tp === "review"
        ? [
            { key: "approve", label: "Approve", primary: true },
            { key: "changes", label: "Request changes" },
          ]
        : [
            { key: "approve", label: nd.act ?? "Approve", primary: true },
            ...(tp === "handoff" && stepId !== "approve" ? [{ key: "hold", label: "Hold" }] : []),
          ];
  return {
    id: `q-${run.id}-${stepId}`,
    kind: tp === "handoff" ? "Ready to merge" : "Approval",
    title,
    detail: `A run of “${libOf(run.wf).name}”.`,
    owner: run.title,
    age: "now",
    options,
    project: "runs",
    ticket: idw,
    cat: tp,
    step: stepId,
    inputs,
    round: 1,
    ...(n ? {} : {}),
  };
}
export function startRun(wfId: string, title: string) {
  const l = libOf(wfId);
  const f = st.files[wfId][st.latest[wfId]];
  const run: Run = { id: `run-${st.runs.length + 1}`, wf: wfId, title };
  const gate = flow(f).find((id) => isGate(f.nodes[id]));
  set({ runs: [...st.runs, run], toast: `Started ${l.label}: ${title}.` });
  if (gate) {
    const a = runAsk(run, f, gate, 0);
    store.mutate((w) => {
      if (!w.asks.some((x) => x.id === a.id)) w.asks.unshift(a);
    });
    ixGroups.set("runs", true);
  }
  return run;
}
export function fireTrigger(id: string) {
  const t = st.triggers.find((x) => x.id === id);
  if (!t) return;
  if (!t.on) {
    set({ toast: "That trigger is off. Switch it on to start the workflow." });
    return;
  }
  startRun(t.wf, t.title);
}
export const setTrigger = (id: string, on: boolean) => set({ triggers: st.triggers.map((t) => (t.id === id ? { ...t, on } : t)) });
/** After a run's gate is answered, the run goes on to its next gate. */
extraHooks.push((id, key) => {
  const a = store.get().asks.find((x) => x.id === id);
  if (a?.project !== "runs" || !a.step || key === "hold" || key === "changes") return;
  const run = st.runs.find((r) => id.startsWith(`q-${r.id}-`));
  if (!run) return;
  const f = st.files[run.wf][st.latest[run.wf]];
  const path = flow(f);
  const next = path.slice(path.indexOf(a.step) + 1).find((x) => isGate(f.nodes[x]));
  if (next)
    later(2500, () => {
      const n = runAsk(run, f, next, 0);
      store.mutate((w) => {
        if (!w.asks.some((x) => x.id === n.id)) w.asks.unshift(n);
      });
    });
});
