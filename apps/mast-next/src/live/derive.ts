import type { Decision, Item, Project, Snapshot } from "../api/contract";
import { groupOf, NO_GROUP } from "./groups";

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
  const known = new Set(s.projects.map((p) => p.id));
  const mk = (id: string, name: string, space: string, items: Item[]): LiveProject => {
    const ids = new Set(items.map((i) => i.id));
    return { id, name, spaceName: spaceName(space), items, decisions: s.decisions.filter((d) => ids.has(d.itemId)) };
  };
  const list = s.projects.map((p: Project) =>
    mk(
      p.id,
      p.name,
      p.spaceId,
      s.items.filter((i) => i.projectId === p.id),
    ),
  );
  // items outside any project sit under their nearest container ("PR reviews"); only the truly loose ones are "Other"
  const loose = new Map<string, { label: string; space: string; items: Item[] }>();
  for (const i of s.items.filter((x) => !known.has(x.projectId ?? ""))) {
    const g = groupOf(s, i);
    const cur = loose.get(g.key) ?? { label: g.label, space: i.spaceId, items: [] };
    cur.items.push(i);
    loose.set(g.key, cur);
  }
  const containers = [...loose.entries()].map(([key, v]) =>
    mk(key === NO_GROUP ? NO_PROJECT : key, key === NO_GROUP ? "Other" : v.label, v.space, v.items),
  );
  return [...list, ...containers.sort((a, b) => Number(a.id === NO_PROJECT) - Number(b.id === NO_PROJECT))];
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

/** Where "Open in Mast" goes for an item: its own chat's link, else the nearest ancestor's chat link, else nowhere. */
export function itemLink(s: Snapshot, item: Item): string | null {
  let cur: Item | undefined = item;
  for (let i = 0; cur && i < 20; i++) {
    for (const id of cur.chatIds) {
      const link = s.chats.find((c) => c.id === id)?.deepLink;
      if (link) return link;
    }
    cur = cur.parentId ? s.items.find((x) => x.id === cur!.parentId) : undefined;
  }
  return null;
}
