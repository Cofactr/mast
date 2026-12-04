import type { Project, Snapshot } from "../api/contract";
import type { Item } from "../api/contract";
import { boardColumns, type Definition } from "../workflow/index.ts";
import { validate } from "../workflow/validate.ts";

/** What the bridge will serve on a project: its effective workflow definition, and the problems it found. The exact contract field is still being settled. */
export interface ProjectWorkflow {
  definition: Definition;
  problems?: { code: string; node?: string | null; message: string }[];
}
export type ProjectWithWorkflow = Project & { workflow?: ProjectWorkflow | null };

export const workflowOf = (s: Snapshot, pid: string): ProjectWorkflow | null =>
  (s.projects.find((p) => p.id === pid) as ProjectWithWorkflow | undefined)?.workflow ?? null;
/** The per-item step that carries the Board: the fan-out with a body. */
export const fanoutOf = (d: Definition): string | undefined =>
  Object.keys(d.nodes).find((id) => d.nodes[id].kind === "fanout" && d.nodes[id].body);
/** Board column names, in the module's order. */
export const columnsOfDefinition = (d: Definition): string[] => {
  const fan = fanoutOf(d);
  return fan ? boardColumns(d, fan) : [];
};
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** The column an item's status points at: a step id, a step title, or a column label. Null when the status names none of them. */
export function placeItem(d: Definition, item: Item, columns: string[]): string | null {
  const s = norm(item.status);
  if (!s) return null;
  for (const [id, n] of Object.entries(d.nodes)) {
    const col = n.board?.col;
    if (!col || !columns.includes(col)) continue;
    const labels = [id, n.title, col, n.board?.group, n.board?.need, n.board?.work, n.board?.done].filter((x): x is string => !!x);
    if (labels.some((l) => norm(l) === s)) return col;
  }
  return null;
}
/** The problems to show: the bridge's, plus what the module's validator finds, without repeats. */
export function problemsOf(w: ProjectWorkflow): { code: string; node: string | null; message: string }[] {
  const all = [...(w.problems ?? []).map((p) => ({ code: p.code, node: p.node ?? null, message: p.message })), ...validate(w.definition)];
  return all.filter((p, i) => all.findIndex((q) => q.code === p.code && q.node === p.node && q.message === p.message) === i);
}
