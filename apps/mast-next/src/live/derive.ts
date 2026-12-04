import type { Decision, Item, Project, Snapshot } from "../api/contract";

export const NO_PROJECT = "none";
export interface LiveProject {
  id: string;
  name: string;
  spaceName: string;
  items: Item[];
  decisions: Decision[];
}
/** Projects as the bridge reports them, with their items and open decisions. Items without a project are grouped last. */
export function projectsOf(s: Snapshot): LiveProject[] {
  const spaceName = (id: string) => s.spaces.find((x) => x.id === id)?.name ?? "";
  const build = (id: string, name: string, space: string): LiveProject => {
    const items = s.items.filter((i) => (i.projectId ?? NO_PROJECT) === id);
    const ids = new Set(items.map((i) => i.id));
    return { id, name, spaceName: spaceName(space), items, decisions: s.decisions.filter((d) => ids.has(d.itemId)) };
  };
  const list = s.projects.map((p: Project) => build(p.id, p.name, p.spaceId));
  const loose = build(NO_PROJECT, "No project", "");
  return loose.items.length ? [...list, loose] : list;
}
export const projectById = (s: Snapshot, id: string) => projectsOf(s).find((p) => p.id === id);
/** Board columns derived from item status, in the order each status first appears. */
export function columnsOf(items: Item[]): { status: string; items: Item[] }[] {
  const cols: { status: string; items: Item[] }[] = [];
  for (const i of items) {
    const c = cols.find((x) => x.status === i.status) ?? (cols.push({ status: i.status, items: [] }), cols[cols.length - 1]);
    c.items.push(i);
  }
  return cols;
}
