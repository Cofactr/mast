import { useSyncExternalStore } from "react";
import { modelOf, setBodyOrder } from "../proj/model";
import { domainIfReady, projectOf } from "../../../api/domain";
const projectMeta = (pid: string) => {
  const d = domainIfReady();
  return d ? projectOf(d, pid) : undefined;
};
import { PRESETS, serialize, type WfFile } from "../wf/schema";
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
export interface LibState {
  links: Record<string, { wf: string; v: number }>;
  latest: Record<string, number>;
  files: Record<string, Record<number, WfFile>>;
  triggers: Trigger[];
  /** Which project's changes popover is open. */
  open: string | null;
}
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
      title: "PR #318 Rate limit login (dana)",
    },
    { id: "weekly", wf: "weekly-update", text: "Every Friday at 15:00, start Weekly update", on: false, title: "Weekly update, week 49" },
    { id: "bug", wf: "bug", text: "When a Linear bug gets the label “agent”, start Bug", on: false, title: "DEP-4162 Scanner beeps twice" },
  ],
  open: null,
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
  setOpen(pid: string | null) {
    set({ open: pid });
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
  const cur = getWf().docs[projectMeta(pid)?.workflowDoc ?? ""]?.good;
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
export const usedBy = (id: string, nameOf: (pid: string) => string = (pid) => projectMeta(pid)?.name ?? pid): string[] => [
  ...Object.entries(st.links)
    .filter(([, l]) => l.wf === id)
    .map(([pid]) => nameOf(pid).replace(/ display critical info$/, "")),
  ...libOf(id).usedExtra,
];
export const projectLabel = (pid: string) => {
  const l = st.links[pid];
  return l ? libOf(l.wf).label : "";
};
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
