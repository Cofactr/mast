import { useState } from "react";
import { Deck, MetricCard } from "../../cards2";
import { VerbPill } from "../../dots";
import { Icon } from "../../ui";
import { ReviewPanel } from "../mission/runview";
import { ShellProvider, type ShellCtx } from "../mission/shellctx";
import type { WNode } from "../../workflows";
import type { Ask, World } from "../../world";
import { DEFS, KIND_WORD, type NodeView, type WfView } from "./layout";

/** Level 4: a node's chat and cards in a side sheet. */
/** ReviewPanel reads the phase A shell context for toasts; the concept supplies a minimal one. */
const SHELL = { toast: () => {} } as unknown as ShellCtx;
export function Sheet({
  wf,
  node,
  view,
  w,
  ask,
  onPress,
  armed,
  onClose,
}: {
  wf: string;
  node: WNode;
  view: WfView;
  w: World;
  ask?: Ask;
  onPress: (askId: string, key: string) => void;
  armed: string | null;
  onClose: () => void;
}) {
  const nv: NodeView = view.nodes[node.id];
  const def = DEFS[wf];
  const outs = def.edges.filter((e) => e.from === node.id);
  const [msgs, setMsgs] = useState<Record<string, { who: "you" | "agent"; text: string }[]>>({});
  const [draft, setDraft] = useState("");
  const key = `${wf}:${node.id}`;
  const mine = msgs[key] ?? [];
  type L = { who: "you" | "agent"; text: string };
  const lines: L[] = [
    ...(nv.agent?.conv ?? []).map((t) => ({ who: "agent" as const, text: t })),
    ...nv.panels.flatMap((p) =>
      p.k === "agent" && p.summary
        ? [{ who: "agent", text: `${p.title} done. ${p.summary}` } as L]
        : p.k === "review" && p.comment
          ? [{ who: "you", text: `Round ${p.round}: ${p.comment}` } as L]
          : [],
    ),
    ...mine,
  ];
  const send = () => {
    const t = draft.trim();
    if (!t) return;
    setMsgs((m) => ({
      ...m,
      [key]: [
        ...(m[key] ?? []),
        { who: "you", text: t },
        { who: "agent", text: `Noted on ${node.title}. I will use it on the next step.` },
      ],
    }));
    setDraft("");
  };
  return (
    <ShellProvider value={SHELL}>
      <aside className="cv-sheet" data-testid="sheet" data-node={node.id} aria-label={`${node.title} details`}>
        <header>
          <span className={`kd k-${node.kind}`}>{KIND_WORD[node.kind] ?? node.kind}</span>
          <b>{node.title}</b>
          <span className={`cst s-${nv.state}`} data-testid="sheet-state">
            {nv.state}
          </span>
          <span className="grow" />
          <button className="ib" aria-label="Close sheet" data-testid="sheet-close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </header>
        <div className="sh-body">
          {nv.verbs && (
            <div className="sh-live">
              <VerbPill verbs={nv.verbs} hue={nv.hue} detail={nv.detail} />
            </div>
          )}
          {ask && !ask.res && (
            <section className="sh-gate" data-testid="sheet-gate">
              <b>{ask.title}</b>
              <p>{ask.detail}</p>
              <div className="opts">
                {ask.options.map((o, i) => (
                  <button
                    key={o.key}
                    className={`btn sm${o.primary ? " primary" : ""}${o.danger ? " danger" : ""}${armed === `${ask.id}:${o.key}` ? " armed" : ""}`}
                    onClick={() => onPress(ask.id, o.key)}
                  >
                    {armed === `${ask.id}:${o.key}` ? "Press again to confirm" : o.label}
                    <kbd className="ckbd">{o.primary ? "A" : i + 1}</kbd>
                  </button>
                ))}
              </div>
            </section>
          )}
          {nv.panels.map((p) =>
            p.k === "metrics" ? (
              p.metrics.map((m) => w.metrics[m] && <MetricCard key={m} m={w.metrics[m]} />)
            ) : p.k === "deck" ? (
              <Deck key={p.id} title={p.title} steps={p.steps} compact />
            ) : (
              p.k === "review" &&
              (p.state === "open" && ask ? (
                <ReviewPanel
                  key={p.id}
                  round={p.round}
                  state={p.state}
                  comment={p.comment}
                  onDecide={(k) => onPress(ask.id, k === "approve" ? "approve" : "changes")}
                />
              ) : (
                <div key={p.id} className="sh-note">
                  Review · round {p.round}: {p.state === "changes" ? "changes requested" : p.state === "approved" ? "approved" : "open"}
                  {p.comment ? ` · “${p.comment}”` : ""}
                </div>
              ))
            ),
          )}
          {nv.agent && (
            <dl className="sh-facts">
              <div>
                <dt>Agent</dt>
                <dd>{nv.agent.name}</dd>
              </div>
              <div>
                <dt>Model</dt>
                <dd>{nv.agent.model}</dd>
              </div>
              <div>
                <dt>Permissions</dt>
                <dd>{nv.agent.perm}</dd>
              </div>
              <div>
                <dt>Calls</dt>
                <dd>{nv.agent.calls}</dd>
              </div>
            </dl>
          )}
          <section>
            <h5>Outcomes</h5>
            <ul className="sh-outs">
              {outs.length ? (
                outs.map((e, i) => (
                  <li key={i}>
                    <code>{e.on ?? "done"}</code> → {def.nodes.find((n) => n.id === e.to)?.title}
                    {e.loop && (
                      <small>
                        {" "}
                        loop · cap {e.loop.cap} · used {view.loops[e.from] ?? 0}
                      </small>
                    )}
                  </li>
                ))
              ) : (
                <li>End of the workflow</li>
              )}
            </ul>
          </section>
          <section className="sh-chat">
            <h5>Chat</h5>
            {lines.length === 0 && <p className="mut">No messages on this node yet.</p>}
            {lines.map((l, i) => (
              <p key={i} className={`m ${l.who}`}>
                {l.who === "agent" && <b>agent </b>}
                {l.text}
              </p>
            ))}
          </section>
        </div>
        <footer>
          <input
            data-testid="sheet-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message this node's agent. Enter sends"
            onKeyDown={(e) => {
              if (e.key === "Enter") send();
              else if (e.key === "Escape") (e.target as HTMLElement).blur();
              e.stopPropagation();
            }}
          />
        </footer>
      </aside>
    </ShellProvider>
  );
}
