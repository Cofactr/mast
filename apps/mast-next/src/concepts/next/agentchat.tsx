import { LiveChat } from "../../live/LiveChat";
import { bridge } from "../../api/bridge";
import { useMemo } from "react";
import { type Domain, projectOf, useDomain } from "../../api/domain";
import type { CardRef } from "../chat/cards";
import type { Msg } from "../chat/Chat";
import { NodeChat } from "./chatpane";
import { ORCHESTRATORS, project } from "./proj/mock";

/** A chat tab for any agent or orchestrator: cards first, built from what the world knows about it. */
export type Dot = "working" | "waiting" | "idle";
export function chatInfo(id: string, w: Domain): { name: string; dot: Dot } | null {
  const o = bridge.get().hasWorkflows ? ORCHESTRATORS.find((x) => x.id === id) : undefined;
  if (o)
    return {
      name: o.name,
      dot: project(w, o.project).need > 0 ? "waiting" : o.project === "quotes" && !projectOf(w, "quotes")?.started ? "idle" : "working",
    };
  const a = w.standIn.chats.find((x) => x.id === id);
  if (!a) return null;
  return { name: a.name, dot: a.state === "working" ? "working" : a.state === "needs" || a.state === "waiting" ? "waiting" : "idle" };
}
/** The chat an inbox item belongs to: its owning agent, the project orchestrator, or Mast Dev. */
export function chatForOwner(owner: string, w: Domain): string {
  const a = w.standIn.chats.find((x) => x.name === owner || x.id === owner);
  if (a) return a.id;
  if (/^DEP-|^Depot/i.test(owner)) return "orch-depot";
  if (/^QTE-|^Supplier/i.test(owner)) return "orch-quotes";
  return "a-coord";
}

function OrchStatus({ w, pid, onOpenAsk }: { w: Domain; pid: string; onOpenAsk: (id: string) => void }) {
  const p = project(w, pid);
  const needs = w.standIn.decisions.filter((a) => !a.res && a.project === pid);
  const planned = pid === "depot" || !!projectOf(w, pid)?.planned;
  const started = pid === "depot" || !!projectOf(w, pid)?.started;
  return (
    <section className="mn-orch1" data-testid="orch-status">
      <span>{started ? "watching" : "not started"}</span>
      {planned && (
        <span>
          {p.merged} of {p.total} merged
        </span>
      )}
      <span>{needs.length > 0 ? `${needs.length} ${needs.length === 1 ? "decision" : "decisions"}` : "no decisions"}</span>
      {needs.length > 0 && (
        <button className="mn-link" data-testid="orch-inbox" onClick={() => onOpenAsk(needs[0].id)}>
          View in the Inbox
        </button>
      )}
    </section>
  );
}

export function AgentChat({ id, onOpenAsk }: { id: string; onOpenAsk: (id: string) => void }) {
  const w = useDomain();
  const info = chatInfo(id, w);
  const a = w.standIn.chats.find((x) => x.id === id);
  const orch = ORCHESTRATORS.find((x) => x.id === id);
  const seed = useMemo<Msg[]>(() => {
    if (orch) {
      const ids = w.standIn.decisions.filter((q) => !q.res && q.project === orch.project).map((q) => q.id);
      const cards: CardRef[] = ids.length ? [{ k: "questions", ref: ids.join(",") }] : [];
      return [
        {
          id: -1,
          who: "agent",
          text: ids.length ? `${ids.length} ${ids.length === 1 ? "decision" : "decisions"}.` : "No decisions right now.",
          cards,
          log: ["read the project item tree", "collected the workers’ end-of-turn reports"],
        },
      ];
    }
    if (!a) return [];
    const cards: CardRef[] = [];
    if (a.ask) cards.push({ k: "questions", ref: a.ask });
    cards.push({ k: "report", ref: a.id });
    const recent = w.standIn.events
      .filter((e) => e.text.includes(a.name))
      .slice(0, 3)
      .map((e) => `${e.t} ${e.text}`);
    return [
      { id: -1, who: "agent", text: `${a.verb}${a.sub ? ` · ${a.sub}` : ""}`, cards, log: recent.length ? recent : ["read agent state"] },
    ];
  }, [id, a?.state, a?.verb, a?.ask, w.standIn.decisions.length, w.standIn.events.length]); // eslint-disable-line
  if (a?.bare) return <LiveChat id={id} />;
  if (!info)
    return (
      <div className="mn-empty" data-testid="chat-missing">
        This chat is no longer available.
      </div>
    );
  return (
    <section className="mn-agentchat" data-testid={`chat-${id}`} data-chat={id}>
      <header className="mn-chath">
        <i className={`mn-sd mn-sd-${info.dot}`} />
        <b>{info.name}</b>
        <span className="mut">{orch ? "orchestrator · a chat on the project item" : (a?.sub ?? a?.model)}</span>
      </header>
      {orch && (
        <div className="mn-orchwrap">
          <OrchStatus w={w} pid={orch.project} onOpenAsk={onOpenAsk} />
        </div>
      )}
      <NodeChat seed={seed} agentId={a?.id} title={info.name} />
    </section>
  );
}
