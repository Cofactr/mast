import type { Item, Snapshot } from "../api/contract";

export const NO_GROUP = "none";
export interface Group {
  key: string;
  label: string;
  space: string;
  /** Most recent open request, 0 when the bridge gives no times. */
  latest: number;
  count: number;
}
/** The nearest named container of an item: its project, else the top item of its parent chain, else none. */
export function groupOf(s: Snapshot, item: Item | undefined): { key: string; label: string; space: string } {
  const spaceName = (id: string | undefined) => s.spaces.find((x) => x.id === id)?.name ?? "";
  if (!item) return { key: NO_GROUP, label: "Other", space: "" };
  const project = s.projects.find((p) => p.id === item.projectId);
  if (project) return { key: `p:${project.id}`, label: project.name, space: spaceName(project.spaceId) };
  let top = item;
  for (let i = 0; i < 20 && top.parentId; i++) {
    const up = s.items.find((x) => x.id === top.parentId);
    if (!up) break;
    top = up;
  }
  // a container is its own group when it has children
  if (top !== item || s.items.some((x) => x.parentId === item.id))
    return { key: `i:${top.id}`, label: top.title, space: spaceName(top.spaceId) };
  return { key: NO_GROUP, label: "Other", space: "" };
}
/** Inbox groups: by space, then most recent open request first; the no-container group is last. */
export function groupsOf(s: Snapshot): Map<string, Group> {
  const out = new Map<string, Group>();
  for (const d of s.decisions) {
    const g = groupOf(
      s,
      s.items.find((i) => i.id === d.itemId),
    );
    const cur = out.get(g.key) ?? { ...g, latest: 0, count: 0 };
    cur.count++;
    cur.latest = Math.max(cur.latest, d.createdAt);
    out.set(g.key, cur);
  }
  return out;
}
/** The same order as the Map: spaces by their busiest group, then groups by how many decisions wait, then the most recent; loose items last. */
export function compareGroups(all: Group[]): (a: Group, b: Group) => number {
  const busiest = new Map<string, number>();
  for (const g of all) busiest.set(g.space, Math.max(busiest.get(g.space) ?? 0, g.count));
  return (a, b) =>
    Number(a.key === NO_GROUP) - Number(b.key === NO_GROUP) ||
    (busiest.get(b.space) ?? 0) - (busiest.get(a.space) ?? 0) ||
    a.space.localeCompare(b.space) ||
    b.count - a.count ||
    b.latest - a.latest;
}
