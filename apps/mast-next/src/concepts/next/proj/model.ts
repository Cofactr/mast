import { outcomesOf, PRESETS, type NodeF, type WfFile } from "../wf/schema";
import { getWf } from "../wf/store";
import { toDefinition } from "../../../workflow/adapter.ts";
import { boardColumns } from "../../../workflow/index.ts";

/** What a project's Board, Graph and asks are made from: the workflow file, and nothing else. */
export interface Step {
  id: string;
  node: NodeF;
  idx: number;
}
export interface Model {
  f: WfFile;
  fan: Step | null;
  pre: Step[];
  body: Step[];
  post: Step[];
  /** step id → the side gate hanging off it */ side: Record<string, string>;
  /** the loop each review-like step sends changes back to */ back: Record<string, string>;
}
const presetFile = (name: string): WfFile | undefined => PRESETS.find((p) => p.id === name)?.file;
/** The live workflow file of a project (edited in the app), or its preset before it was copied. */
export const fileOf = (docName: string, presetId = docName): WfFile => getWf().docs[docName]?.good ?? presetFile(presetId)!;
const primary = (f: WfFile, id: string): string | undefined => {
  const n = f.nodes[id];
  if (!n || n.kind === "end") return undefined;
  const on = outcomesOf(n)[0];
  return f.edges.find((e) => e.from === id && e.on === on && !e.loop)?.to;
};
function chain(f: WfFile, from: string | undefined, stop?: (id: string) => boolean): Step[] {
  const out: Step[] = [];
  const seen = new Set<string>();
  let cur = from;
  while (cur && f.nodes[cur] && !seen.has(cur) && f.nodes[cur].kind !== "end") {
    seen.add(cur);
    if (stop?.(cur)) break;
    out.push({ id: cur, node: f.nodes[cur], idx: out.length });
    cur = primary(f, cur);
  }
  return out;
}
export function modelOf(f: WfFile): Model {
  const fanId = Object.keys(f.nodes).find((id) => f.nodes[id].kind === "fanout" && f.nodes[id].body);
  const isFan = (id: string) => id === fanId;
  const pre = chain(f, f.start, isFan);
  const fan = fanId ? { id: fanId, node: f.nodes[fanId], idx: 0 } : null;
  const body = fan ? chain(f, fan.node.body!.entry) : [];
  const post = fan ? chain(f, primary(f, fan.id)) : [];
  const inBody = new Set(body.map((s) => s.id));
  const side: Record<string, string> = {};
  const back: Record<string, string> = {};
  for (const s of body)
    for (const e of f.edges) {
      if (e.from !== s.id) continue;
      if (e.loop && inBody.has(e.to)) {
        back[s.id] = e.to;
        continue;
      }
      if (!e.loop && e.on !== outcomesOf(s.node)[0] && f.nodes[e.to]?.kind === "gate" && !inBody.has(e.to)) side[s.id] = e.to;
    }
  return {
    f,
    fan,
    pre: pre.map((s, i) => ({ ...s, idx: i })),
    body: body.map((s, i) => ({ ...s, idx: i })),
    post: post.map((s, i) => ({ ...s, idx: i })),
    side,
    back,
  };
}
export const isGate = (n: NodeF) => n.kind === "gate" || n.kind === "review";
export type Flags = Record<string, boolean>;
export const applicable = (body: Step[], flags: Flags = {}) => body.filter((s) => !s.node.when || flags[s.node.when.flag]);
/** Board columns: the steps of the per-item body that have a `board` label, in order. */
const columnNames = new WeakMap<WfFile, string[]>();
/** Board column names in the workflow module's order, kept per file so a render does not rebuild them. */
const namesOf = (m: Model): string[] => {
  if (!m.fan) return [];
  let names = columnNames.get(m.f);
  if (!names) columnNames.set(m.f, (names = boardColumns(toDefinition(m.f), m.fan.id)));
  return names;
};
export const columnsOf = (m: Model) => {
  const names = namesOf(m);
  return m.body.filter((s) => s.node.board).sort((a, b) => names.indexOf(a.node.board!.col) - names.indexOf(b.node.board!.col));
};
export const hasLane = (f: WfFile) => !!modelOf(f).fan;

export type SourceKind = "linear" | "github" | "list" | "none";
export interface Source {
  kind: SourceKind;
  text: string;
  link?: string;
}
/** Where items come from. IDs and titles come from the source; Linear and GitHub links appear only for those sources. */
export function sourceOf(f: WfFile): Source {
  const t = f.trigger;
  if (t.kind === "linear" || t.kind === "ticket" || t.kind === "queue")
    return { kind: "linear", text: `Tickets from the Linear project “${t.source}”`, link: "Open in Linear" };
  if (t.kind === "github")
    return { kind: "github", text: `Issues in ${t.source} labelled “${t.label ?? "agent-ready"}”`, link: "Open on GitHub" };
  if (t.kind === "manual" || t.kind === "list") return { kind: "list", text: "Items from a list typed into the project" };
  return { kind: "none", text: "No ticket source: the coordinator splits your request into work items" };
}

/** Put the steps of the per-item body in a new order: the chain of primary edges is rebuilt, other edges stay. */
export function setBodyOrder(f: WfFile, ids: string[]) {
  const M = modelOf(f);
  const fan = M.fan;
  if (!fan || !ids.length) return;
  const last = M.body[M.body.length - 1];
  const primaryOf = (sid: string) => outcomesOf(f.nodes[sid])[0];
  const endTo = f.edges.find((e) => e.from === last.id && e.on === primaryOf(last.id) && !e.loop)?.to;
  const inBody = new Set(M.body.map((x) => x.id));
  f.edges = f.edges.filter((e) => !(inBody.has(e.from) && e.on === primaryOf(e.from) && !e.loop && (inBody.has(e.to) || e.to === endTo)));
  ids.forEach((sid, k) => {
    const to = k < ids.length - 1 ? ids[k + 1] : endTo;
    if (to) f.edges.push({ from: sid, on: primaryOf(sid), to });
  });
  f.nodes[fan.id].body = { entry: ids[0] };
}
