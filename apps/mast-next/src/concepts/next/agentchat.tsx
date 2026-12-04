import { LiveChat } from "../../live/LiveChat";
import { bridge } from "../../api/bridge";
import { useMemo } from "react";
import { useWorld, type World } from "../../world";
import type { CardRef } from "../chat/cards";
import type { Msg } from "../chat/Chat";
import { NodeChat } from "./chatpane";
import { ORCHESTRATORS, project } from "./proj/mock";

/** A chat tab for any agent or orchestrator: cards first, built from what the world knows about it. */
export type Dot = "working" | "waiting" | "idle";
export function chatInfo(id: string, w: World): { name: string; dot: Dot } | null {
  const o = bridge.get().hasWorkflows ? ORCHESTRATORS.find((x) => x.id === id) : undefined;
  if (o)
    return {
      name: o.name,
      dot: project(w, o.project).need > 0 ? "waiting" : o.project === "quotes" && !w.proj?.quotes?.started ? "idle" : "working",
    };
  const a = w.agents.find((x) => x.id === id);
  if (!a) return null;
  return { name: a.name, dot: a.state === "working" ? "working" : a.state === "needs" || a.state === "waiting" ? "waiting" : "idle" };
}
/** The chat an inbox item belongs to: its owning agent, the project orchestrator, or Mast Dev. */
export function chatForOwner(owner: string, w: World): string {
  const a = w.agents.find((x) => x.name === owner || x.id === owner);
  if (a) return a.id;
  if (/^DEP-|^Depot/i.test(owner)) return "orch-depot";
  if (/^QTE-|^Supplier/i.test(owner)) return "orch-quotes";
  return "a-coord";
}

function OrchStatus({ w, pid, onOpenAsk }: { w: World; pid: string; onOpenAsk: (id: string) => void }) {
  const p = project(w, pid);
  const needs = w.asks.filter((a) => !a.res && a.project === pid);
  const planned = pid === "depot" || !!w.proj?.[pid]?.planned;
  const started = pid === "depot" || !!w.proj?.[pid]?.started;
  const building = p.tickets.filter((t) => t.group === "build" && t.cells.build.state === "working");
  return (
    <section className="cx-card mn-orch" data-testid="orch-status">
      <header>
        <b>Status</b>
        <span className="cx-chip run">{started ? "watching" : "not started"}</span>
        <span className="grow" />
        <small>never approves or answers for you</small>
      </header>
      <ul>
        <li>
          <i className={`mn-sd mn-sd-${planned ? "done" : started ? "working" : "idle"}`} />
          Planning
          <span>
            {planned ? "plan approved · 12 of 12 sheet rows decided" : started ? "working on the Human Doc questions" : "waiting to start"}
          </span>
        </li>
        <li>
          <i className={`mn-sd mn-sd-${planned ? "working" : "idle"}`} />
          Design<span>{planned ? `${p.designDone} of ${p.designTotal} done` : "—"}</span>
        </li>
        <li>
          <i className={`mn-sd mn-sd-${planned ? "working" : "idle"}`} />
          Tickets
          <span>{planned ? `${p.merged} of ${p.total} merged · ${building.length} being built · ${needs.length} need you` : "—"}</span>
        </li>
      </ul>
      {needs.length > 0 && (
        <div className="mn-orch-needs" data-testid="orch-needs">
          <b>Needs you:</b>
          {needs.slice(0, 4).map((a) => (
            <button key={a.id} className="mn-chip" onClick={() => onOpenAsk(a.id)}>
              <i className="mn-wdot" /> {a.title}
            </button>
          ))}
          {needs.length > 4 && <span className="mut">and {needs.length - 4} more in the inbox</span>}
        </div>
      )}
    </section>
  );
}

export function AgentChat({ id, onOpenAsk }: { id: string; onOpenAsk: (id: string) => void }) {
  const w = useWorld();
  const info = chatInfo(id, w);
  const a = w.agents.find((x) => x.id === id);
  const orch = ORCHESTRATORS.find((x) => x.id === id);
  const seed = useMemo<Msg[]>(() => {
    if (orch) {
      const ids = w.asks.filter((q) => !q.res && q.project === orch.project).map((q) => q.id);
      const cards: CardRef[] = ids.length ? [{ k: "questions", ref: ids.join(",") }] : [];
      return [
        {
          id: -1,
          who: "agent",
          text: ids.length ? `${ids.length} need${ids.length === 1 ? "s" : ""} you.` : "Nothing needs you right now.",
          cards,
          log: ["read the project item tree", "collected the workers’ end-of-turn reports"],
        },
      ];
    }
    if (!a) return [];
    const cards: CardRef[] = [];
    if (a.ask) cards.push({ k: "questions", ref: a.ask });
    cards.push({ k: "report", ref: a.id });
    const recent = w.events
      .filter((e) => e.text.includes(a.name))
      .slice(0, 3)
      .map((e) => `${e.t} ${e.text}`);
    return [
      { id: -1, who: "agent", text: `${a.verb}${a.sub ? ` · ${a.sub}` : ""}`, cards, log: recent.length ? recent : ["read agent state"] },
    ];
  }, [id, a?.state, a?.verb, a?.ask, w.asks.length, w.events.length]); // eslint-disable-line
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
