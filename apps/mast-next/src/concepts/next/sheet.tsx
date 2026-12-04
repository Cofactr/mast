import { useMemo } from "react";
import { Deck, MetricCard } from "../../cards2";
import { Icon } from "../../ui";
import { ReviewPanel } from "../mission/runview";
import { ShellProvider, type ShellCtx } from "../mission/shellctx";
import type { CardRef } from "../chat/cards";
import type { Msg } from "../chat/Chat";
import { DEFS, KIND_WORD } from "../canvas/layout";
import type { SheetArgs } from "../canvas/CanvasConcept";
import { NodeChat } from "./chatpane";
import { tabs } from "./tabs";

/** Level 4 in Mast Next: the node's chat, cards first. */
const SHELL = { toast: () => {} } as unknown as ShellCtx;
export function NextSheet({ wf, node, view, w, ask, onPress, onClose }: SheetArgs) {
  const nv = view.nodes[node.id];
  const def = DEFS[wf];
  const outs = def.edges.filter((e) => e.from === node.id);
  const agent = nv.agent;
  const seed = useMemo<Msg[]>(() => {
    const cards: CardRef[] = [];
    if (ask && !ask.res) cards.push({ k: "questions", ref: ask.id });
    if (agent) cards.push({ k: "report", ref: agent.id });
    for (const p of nv.panels) if (p.k === "metrics") for (const m of p.metrics) if (w.metrics[m]) cards.push({ k: "metric", ref: m });
    return [
      {
        id: -1,
        who: "agent",
        text: nv.state === "waiting" ? "Waiting on you." : nv.state === "running" ? "Working on it." : undefined,
        cards,
        log: ["read node state"],
      },
    ];
  }, [node.id, nv.state, ask?.id, ask?.res, agent?.id]); // eslint-disable-line
  const reviewOpen = nv.panels.find((p) => p.k === "review" && p.state === "open" && ask);
  return (
    <ShellProvider value={SHELL}>
      <aside className="cv-sheet nx-sheet" data-testid="sheet" data-node={node.id} aria-label={`${node.title} details`}>
        <header>
          <span className={`kd k-${node.kind}`}>{KIND_WORD[node.kind] ?? node.kind}</span>
          <b>{node.title}</b>
          <span className={`cst s-${nv.state}`} data-testid="sheet-state">
            {nv.state}
          </span>
          <span className="grow" />
          {agent && (
            <button
              className="btn sm"
              data-testid="open-in-tab"
              title="Move this chat into its own tab"
              onClick={() => tabs.open(`chat:${agent.id}`)}
            >
              Open in tab
            </button>
          )}
          <button className="ib" aria-label="Close sheet" data-testid="sheet-close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </header>
        <div className="sh-body">
          {reviewOpen?.k === "review" && ask && (
            <ReviewPanel
              round={reviewOpen.round}
              state="open"
              comment={reviewOpen.comment}
              onDecide={(k) => onPress(ask.id, k === "approve" ? "approve" : "changes")}
            />
          )}
          {nv.panels.map((p) =>
            p.k === "deck" ? <Deck key={p.id} title={p.title} steps={p.steps} compact /> : p.k === "metrics" ? null : null,
          )}
          <div className="sh-outs-row">
            {outs.length ? (
              outs.map((e, i) => (
                <span key={i} className="chip">
                  <code>{e.on ?? "done"}</code> → {def.nodes.find((n) => n.id === e.to)?.title}
                  {e.loop && (
                    <small>
                      {" "}
                      cap {e.loop.cap} · used {view.loops[e.from] ?? 0}
                    </small>
                  )}
                </span>
              ))
            ) : (
              <span className="chip">end of the workflow</span>
            )}
          </div>
          <NodeChat seed={seed} agentId={agent?.id} title={node.title} />
        </div>
      </aside>
    </ShellProvider>
  );
}
void MetricCard;
