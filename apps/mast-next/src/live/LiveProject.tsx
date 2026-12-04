import { useState } from "react";
import { useBridge } from "../api/bridge";
import { DecisionActions } from "./DecisionActions";
import { tabs } from "../concepts/next/tabs";
import { boardOf, STATES, type Card } from "./board";
import { itemLink, projectById } from "./derive";
import { clipWords } from "./parseRequest";
import { boardKeys, focusOnOpen } from "./boardKeys";
import { chatLabels } from "./roles";
import { Loading } from "./Loading";
import "./live.css";

function CardView({ c }: { c: Card }) {
  const { snapshot } = useBridge();
  const { item, decisions } = c;
  const link = itemLink(snapshot, item);
  const latest = [...c.chats].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0];
  return (
    <article
      className={`mn-live-item${latest ? " clickable" : ""}`}
      data-board-item
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget && latest) tabs.open(`chat:${latest.id}`);
      }}
      data-testid={`live-item-${item.id}`}
      onClick={() => latest && tabs.open(`chat:${latest.id}`)}
    >
      <b>{item.title}</b>
      <div className="mn-live-refs">
        {item.externalReferences.map((r, k) => (
          <a key={k} className="mn-link" href={r.url} target="_blank" rel="noreferrer">
            {r.label ?? r.kind}
          </a>
        ))}
        {c.chats.map((chat, i) => (
          <button
            key={chat.id}
            className="mn-link"
            onClick={(e) => {
              e.stopPropagation();
              tabs.open(`chat:${chat.id}`);
            }}
          >
            {chatLabels(c.chats.map((x) => ({ title: x.title, at: x.lastActivityAt })))[i]}
          </button>
        ))}
        {link && (
          <a className="mn-link" href={link}>
            Open item in Mast
          </a>
        )}
      </div>
      {decisions.map((d, i) => (
        <div key={d.id} className={`mn-live-decision${i === 0 ? " first" : ""}`} data-testid={`board-decision-${d.id}`}>
          <i className="mn-wdot" />
          <button
            className="mn-decision-text"
            data-testid={`board-details-${d.id}`}
            onClick={(e) => {
              e.stopPropagation();
              tabs.open(`evidence:${d.id}`);
            }}
          >
            {clipWords(decisionLabel(d.text), 80)}
          </button>
          <DecisionActions askId={d.id} linkClass="mn-link mn-quiet" />
        </div>
      ))}
    </article>
  );
}

/** An umbrella request ("Decide 7 open rows in …") is one row: "7 questions". */
const decisionLabel = (text: string) => {
  const m = text.match(/^(?:Decide )?(\d+) open (?:rows?|questions?)\b/i);
  return m ? `${m[1]} ${m[1] === "1" ? "question" : "questions"}` : text;
};
/** A project when the bridge serves only the contract: the leaf work items as cards, in rows by section and columns by state. Graph and the workflow views wait for definitions. */
export function LiveProject({ pid }: { pid: string }) {
  const { snapshot } = useBridge();
  const [showDone, setShowDone] = useState(false);
  const p = projectById(snapshot, pid);
  if (snapshot.ready === false) return <Loading />;
  if (!p)
    return (
      <div className="mn-empty" data-testid="project-missing">
        This project is no longer available.
      </div>
    );
  const sections = boardOf(snapshot, pid);
  const count = (state: string) => sections.reduce((n, sec) => n + sec.cards.filter((c) => c.state === state).length, 0);
  // empty columns are left out, and Done stays folded until you ask for it
  const doneCount = count("done");
  const shown = STATES.filter((s) => (s.id === "done" ? showDone && doneCount > 0 : count(s.id) > 0));
  const cols = { gridTemplateColumns: `160px repeat(${Math.max(1, shown.length)}, minmax(200px, 1fr))` };
  return (
    <div
      className="pj mn-live-project"
      data-testid="project-hub"
      data-mode="watch"
      data-view="board"
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={boardKeys}
    >
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title">{p.name}</h2>
        </div>
        <span className="grow" />
        {p.decisions.length > 0 && (
          <span className="pj-need" data-testid="project-need">
            {p.decisions.length} {p.decisions.length === 1 ? "decision" : "decisions"}
          </span>
        )}
      </header>
      <div className="mn-live-grid" data-testid="live-board">
        <div className="mn-live-head" style={cols}>
          <span />
          {shown.map((s) => (
            <b key={s.id} data-testid={`live-col-${s.id}`}>
              {s.label}{" "}
              <small>
                {count(s.id)} {count(s.id) === 1 ? "ticket" : "tickets"}
                {s.id === "needs" ? ` · ${p.decisions.length} ${p.decisions.length === 1 ? "decision" : "decisions"}` : ""}
              </small>
            </b>
          ))}
        </div>
        {sections.map((sec) => (
          <section key={sec.key} className="mn-live-row" style={cols} data-testid={`live-section-${sec.key}`}>
            <h3>
              {sec.title} <small>{sec.cards.length}</small>
            </h3>
            {shown.map((s) => (
              <div key={s.id} className="mn-live-cell" data-testid={`live-cell-${sec.key}-${s.id}`}>
                {sec.cards
                  .filter((c) => c.state === s.id)
                  .map((c) => (
                    <CardView key={c.item.id} c={c} />
                  ))}
              </div>
            ))}
          </section>
        ))}
        {doneCount > 0 && (
          <div className="mn-live-donerow">
            <button className="mn-link" data-testid="live-show-done" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
              {showDone ? "Hide done" : `Done · ${doneCount} ${doneCount === 1 ? "ticket" : "tickets"}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
