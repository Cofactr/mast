import type { Item, ProjectWorkflow, Snapshot } from "../api/contract";
import { boardColumns, type Definition } from "../workflow/index.ts";
import { validate } from "../workflow/validate.ts";

export type { ProjectWorkflow } from "../api/contract";
export const workflowOf = (s: Snapshot, pid: string): ProjectWorkflow | null => s.projects.find((p) => p.id === pid)?.workflow ?? null;
/** The per-item step that carries the Board: the fan-out with a body. */
export const fanoutOf = (d: Definition): string | undefined =>
  Object.keys(d.nodes).find((id) => d.nodes[id].kind === "fanout" && d.nodes[id].body);
/** Board column names, in the module's order. */
export const columnsOfDefinition = (d: Definition): string[] => {
  const fan = fanoutOf(d);
  return fan ? boardColumns(d, fan) : [];
};
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** The Board column of a step: the step's own label, or, for a side step such as a gate hanging off another, the nearest earlier step that has one. */
function columnOfNode(d: Definition, nodeId: string, columns: string[]): string | null {
  const seen = new Set<string>();
  let queue = [nodeId];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id) || !d.nodes[id]) continue;
    seen.add(id);
    const col = d.nodes[id].board?.col;
    if (col && columns.includes(col)) return col;
    queue = queue.concat(d.edges.filter((e) => e.to === id && !e.loop).map((e) => e.from));
  }
  return null;
}
/** Where an item sits on the Board: by the step the engine recorded for it when there is one, otherwise by what its status says. `stepSet` tells the two apart. */
export function placeItem(d: Definition, item: Item, columns: string[]): { col: string | null; stepSet: boolean } {
  if (item.workflowStep) return { col: columnOfNode(d, item.workflowStep.nodeId, columns), stepSet: true };
  const s = norm(item.status);
  if (!s) return { col: null, stepSet: false };
  for (const [id, n] of Object.entries(d.nodes)) {
    const col = n.board?.col;
    if (!col || !columns.includes(col)) continue;
    const labels = [id, n.title, col, n.board?.group, n.board?.need, n.board?.work, n.board?.done].filter((x): x is string => !!x);
    if (labels.some((l) => norm(l) === s)) return { col, stepSet: false };
  }
  return { col: null, stepSet: false };
}
/** The problems to show: the bridge's, plus what the module's validator finds, without repeats. */
export function problemsOf(w: ProjectWorkflow): { code: string; node: string | null; message: string }[] {
  const all = [...w.problems.map((p) => ({ code: p.code, node: p.node, message: p.message })), ...validate(w.definition)];
  return all.filter((p, i) => all.findIndex((q) => q.code === p.code && q.node === p.node && q.message === p.message) === i);
}
