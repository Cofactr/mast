import type { Snapshot } from "../api/contract";
import { agentState } from "../api/fromContract";
import { clipWords } from "../acting/parseRequest";
import { boardOf } from "./board";
import type { LiveProject } from "./derive";

export interface MapSummary {
  working: number;
  /** The most recent time one of the project's chats was active, or a recent event happened. */
  lastActivity: number | null;
  /** Where work is waiting and what is finished: "Tickets: 3 decisions · Planning done". */
  where: string;
  /** The age of the oldest open decision, in milliseconds. */
  oldest: number | null;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Everything the Map card says about a project, from the snapshot alone. */
export function summaryOf(s: Snapshot, p: LiveProject): MapSummary {
  const ids = new Set(p.items.flatMap((i) => i.chatIds));
  const chats = s.chats.filter((c) => ids.has(c.id));
  const events = (s.recent ?? []).filter((r) => r.projectId === p.id).map((r) => r.at);
  const times = [...chats.map((c) => c.lastActivityAt ?? 0), ...events].filter((t) => t > 0);
  // sections of the Board; a stage that is itself a card counts as its own section
  const parts = boardOf(s, p.id).flatMap((sec) =>
    sec.key === "stages" && sec.title === "Stages"
      ? sec.cards.map((c) => ({ title: clipWords(c.item.title, 32), decisions: c.decisions.length, done: c.state === "done" }))
      : [
          {
            title: sec.title,
            decisions: sec.cards.reduce((n, c) => n + c.decisions.length, 0),
            done: sec.cards.length > 0 && sec.cards.every((c) => c.state === "done"),
          },
        ],
  );
  const needy = parts.filter((x) => x.decisions > 0).sort((a, b) => b.decisions - a.decisions)[0];
  const done = parts.find((x) => x.done);
  const where = [needy ? `${needy.title}: ${plural(needy.decisions, "decision", "decisions")}` : "", done ? `${done.title} done` : ""]
    .filter(Boolean)
    .join(" · ");
  const oldest = p.decisions.length ? Date.now() - Math.min(...p.decisions.map((d) => d.createdAt)) : null;
  return {
    working: chats.filter((c) => agentState(c.status) === "working" && !s.decisions.some((d) => d.chatId === c.id)).length,
    lastActivity: times.length ? Math.max(...times) : null,
    where,
    oldest,
  };
}
