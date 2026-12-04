import type { Chat, Decision, Item, Snapshot } from "../api/contract";
import { agentState } from "../api/fromContract";
import { projectById } from "./derive";

export type BoardState = "needs" | "working" | "waiting" | "notstarted" | "done";
export const STATES: { id: BoardState; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "waiting", label: "Waiting" },
  { id: "notstarted", label: "Not started" },
  { id: "done", label: "Done" },
];
/** An engine status in plain words: "userActionRequired" becomes "user action required". */
export const plain = (status: string) =>
  status
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .trim();
const DONE = /done|complete|merged|closed|shipped|cancel/i;
export interface Card {
  item: Item;
  state: BoardState;
  decisions: Decision[];
  chats: Chat[];
}
export interface Section {
  key: string;
  title: string;
  cards: Card[];
}
const stateOf = (item: Item, decisions: Decision[], chats: Chat[]): BoardState => {
  if (DONE.test(item.status)) return "done";
  if (decisions.length) return "needs";
  const states = chats.map((c) => agentState(c.status));
  if (states.includes("working")) return "working";
  if (chats.length) return "waiting";
  return "notstarted";
};
/** The cards of a project are its leaf work items. Sections are the children of the project's top item, and a leaf that is itself a section card sits under "Stages". */
export function boardOf(s: Snapshot, pid: string): Section[] {
  const p = projectById(s, pid);
  if (!p) return [];
  const ids = new Set(p.items.map((i) => i.id));
  const kids = new Map<string, Item[]>();
  for (const i of p.items) if (i.parentId && ids.has(i.parentId)) kids.set(i.parentId, [...(kids.get(i.parentId) ?? []), i]);
  const tops = p.items.filter((i) => !i.parentId || !ids.has(i.parentId));
  const root = p.items.find((i) => i.isProject && kids.has(i.id)) ?? (tops.length === 1 && kids.has(tops[0].id) ? tops[0] : undefined);
  const sectionRoots = root ? (kids.get(root.id) ?? []) : tops;
  const leavesOf = (i: Item): Item[] => (kids.has(i.id) ? kids.get(i.id)!.flatMap(leavesOf) : [i]);
  const card = (item: Item): Card => {
    const decisions = s.decisions.filter((d) => d.itemId === item.id);
    const chats = s.chats.filter((c) => item.chatIds.includes(c.id));
    return { item, state: stateOf(item, decisions, chats), decisions, chats };
  };
  const out: Section[] = [];
  const stages: Item[] = [];
  for (const r of sectionRoots) {
    if (kids.has(r.id)) out.push({ key: r.id, title: r.title, cards: leavesOf(r).map(card) });
    else stages.push(r);
  }
  if (stages.length) out.unshift({ key: "stages", title: root ? "Stages" : "Items", cards: stages.map(card) });
  return out;
}
