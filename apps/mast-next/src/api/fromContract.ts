import { resolvedLocal } from "./bridge";
import { groupOf } from "../live/groups";
import { toWfFile } from "../workflow/adapter.ts";
import { ago } from "../acting/time";
import { cleanTitle, plainQuestion } from "../acting/parseRequest";
import type { Agent, Ask, World } from "../world";
import { initialWorld } from "../world";
import type { Chat, Decision, Snapshot, Vitals } from "./contract";
import type { Extras, ViewModel } from "./types";

export const agentState = (status: string): Agent["state"] => {
  const s = status.toLowerCase();
  if (s.includes("error") || s.includes("fail")) return "error";
  if (s.includes("need") || s.includes("input")) return "needs";
  if (s.includes("wait")) return "waiting";
  if (s.includes("work") || s.includes("run")) return "working";
  return "idle";
};
const bareAgent = (c: Chat, asking: boolean): Agent => ({
  id: c.id,
  name: c.title,
  hue: "cobalt",
  perm: "manual",
  // a chat with a decision open is waiting on you, whatever its status says
  state: asking ? "waiting" : agentState(c.status),
  verb: asking ? "waiting on you" : c.status,
  model: c.model ?? "",
  win: 1,
  tools: [],
  used: [],
  subs: [],
  conv: [],
  started: "",
  calls: 0,
  bare: true,
});
const bareAsk = (d: Decision, snapshot: Snapshot): Ask => {
  const item = snapshot.items.find((i) => i.id === d.itemId);
  const chat = snapshot.chats.find((c) => c.id === d.chatId);
  return {
    id: d.id,
    kind: "Question",
    title: plainQuestion(cleanTitle(d.text)),
    detail: d.info ?? "",
    owner: chat?.title ?? item?.title ?? "",
    age: ago(d.createdAt),
    options: [{ key: "mast", label: "Decide in Mast", primary: true }],
    project: groupOf(snapshot, item).key,
    ticket: item?.title ?? d.itemTitle ?? undefined,
    cat: d.kind,
    bare: true,
    createdAt: d.createdAt,
  };
};
/** A world with nothing in it, for a bridge that serves only the contract. */
const emptyWorld = (): World => {
  const w = initialWorld();
  return {
    ...w,
    agents: [],
    asks: [],
    runs: {},
    events: [],
    metrics: {},
    decisions: [],
    proj: {},
    rules: [],
    chat: [],
    banner: null,
    spot: null,
  };
};

/** Adapt the bridge data to what the screens read. Contract data decides which chats and decisions exist; extras add the detail the contract lacks. */
/** The engine's display title; the cleaned raw title only for an older snapshot that lacks it. */
const displayOf = (c: Chat, prefixes: string[]) => {
  const t = c.displayTitle?.trim() || cleanTitle(c.title);
  // the space or project name before a colon is already on screen elsewhere
  const m = t.match(/^([^:]{2,40}):\s+(\S.*)$/);
  return m && prefixes.includes(m[1].toLowerCase()) ? m[2] : t;
};
export function toViewModel(raw: Snapshot, vitals: Vitals, extras: Extras | null): ViewModel {
  const snapshot: Snapshot = {
    ...raw,
    chats: raw.chats.map((c) => ({
      ...c,
      title: displayOf(c, [...raw.spaces.map((s) => s.name.toLowerCase()), ...raw.projects.map((p) => p.name.toLowerCase())]),
    })),
  };
  const base = extras?.world ?? emptyWorld();
  const asking = (id: string) => snapshot.decisions.some((d) => d.chatId === id);
  const richAgent = new Map(base.agents.map((a) => [a.id, a]));
  const richAsk = new Map(base.asks.map((a) => [a.id, a]));
  const world: World = {
    ...base,
    agents: snapshot.chats.map((c) => ({
      ...(richAgent.get(c.id) ?? bareAgent(c, asking(c.id))),
      id: c.id,
      name: c.title,
      state: asking(c.id) ? "waiting" : agentState(c.status),
    })),
    asks: [
      ...snapshot.decisions.map((d) => richAsk.get(d.id) ?? bareAsk(d, snapshot)),
      ...resolvedLocal.asks.filter((a) => !snapshot.decisions.some((d) => d.id === a.id)),
    ],
  };
  return {
    snapshot,
    vitals,
    world,
    items: extras?.items ?? {},
    workflows: Object.fromEntries(Object.entries(extras?.workflows ?? {}).map(([name, d]) => [name, toWfFile(d, extras?.layouts?.[name])])),
    hasWorkflows: !!extras && Object.keys(extras.workflows).length > 0,
  };
}
