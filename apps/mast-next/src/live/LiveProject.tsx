import { useEffect, useState } from "react";
import { useBridge } from "../api/bridge";
import { DecisionActions } from "../acting/DecisionActions";
import { tabs } from "../concepts/next/tabs";
import { boardOf, STATES, type Card } from "./board";
import { itemLink, projectById } from "./derive";
import { clipWords } from "../acting/parseRequest";
import { boardKeys, focusOnOpen } from "./boardKeys";
import { chatLabels } from "../acting/roles";
import { Loading } from "../acting/Loading";
import { WorkflowViews } from "../concepts/next/proj/Setup";
import { useWf, wf } from "../concepts/next/wf/store";
import { toWfFile } from "../workflow/adapter.ts";
import { columnsOfDefinition, placeItem, problemsOf, workflowOf } from "./definition";
import { ItemActions } from "../acting/ItemActions";
import { startChat } from "../acting/StartChat";
import "../acting/live.css";

function CardView({ c, stepUnset }: { c: Card; stepUnset?: boolean }) {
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
      <div className="mn-live-cardhead">
        <b>{item.title}</b>
        <ItemActions itemId={item.id} />
      </div>
      {stepUnset && (
        <span className="mut mn-unset" data-testid={`step-unset-${item.id}`}>
          Step not set
        </span>
      )}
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
  const [view, setView] = useState<"board" | "graph" | "tree" | "form" | "prose">("board");
  const p = projectById(snapshot, pid);
  const workflow = workflowOf(snapshot, pid);
  const docName = `project:${pid}`;
  const W = useWf();
  // the project's own definition drives the Board columns and the Graph, Tree, Form and Prose views
  useEffect(() => {
    if (workflow) wf.put(docName, toWfFile(workflow.definition, workflow.layout));
  }, [workflow, docName]);
  if (snapshot.ready === false) return <Loading />;
  if (!p)
    return (
      <div className="mn-empty" data-testid="project-missing">
        This project is no longer available.
      </div>
    );
  const sections = boardOf(snapshot, pid);
  const defCols = workflow ? columnsOfDefinition(workflow.definition) : [];
  const useDef = defCols.length > 0;
  /** The column of a card: from the definition when there is one, otherwise from its state. */
  const colOf = (c: Card): string =>
    !useDef ? c.state : c.state === "done" ? "done" : (placeItem(workflow!.definition, c.item, defCols).col ?? "other");
  const count = (col: string) => sections.reduce((n, sec) => n + sec.cards.filter((c) => colOf(c) === col).length, 0);
  // without a definition empty columns are left out; with one every defined column shows. Done stays folded until you ask for it
  const decs = (col: string) =>
    sections.reduce((n, sec) => n + sec.cards.filter((c) => colOf(c) === col).reduce((m, c) => m + c.decisions.length, 0), 0);
  const doneCount = count("done");
  const columns: { id: string; label: string }[] = useDef
    ? [...defCols.map((c) => ({ id: c, label: c })), { id: "other", label: "Other" }, { id: "done", label: "Done" }]
    : STATES;
  const shown = columns.filter((c) =>
    c.id === "done" ? showDone && doneCount > 0 : c.id === "other" ? count("other") > 0 : useDef || count(c.id) > 0,
  );
  const problems = workflow ? problemsOf(workflow) : [];
  const cols = { gridTemplateColumns: `160px repeat(${Math.max(1, shown.length)}, minmax(200px, 1fr))` };
  return (
    <div
      className="pj mn-live-project"
      data-testid="project-hub"
      data-mode="watch"
      data-view={view}
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={boardKeys}
    >
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title">{p.name}</h2>
          {workflow && (
            <span className="mut mn-wfver" data-testid="workflow-version">
              {workflow.name} v{workflow.version}
              {workflow.latestVersion > workflow.version ? ` · v${workflow.latestVersion} available` : ""}
              {workflow.hasOverrides ? " · has its own changes" : ""}
            </span>
          )}
        </div>
        <span className="grow" />
        <button className="btn sm" data-testid="project-start-chat" onClick={() => startChat.open({ kind: "project", id: pid })}>
          Start a chat
        </button>
        <ItemActions projectId={pid} label={`Actions for ${p.name}`} />
        {p.decisions.length > 0 && (
          <span className="pj-need" data-testid="project-need">
            {p.decisions.length} {p.decisions.length === 1 ? "decision" : "decisions"}
          </span>
        )}
      </header>
      {workflow && (
        <div className="pjseg mn-live-views" role="tablist" aria-label="View" data-testid="live-views">
          {(
            [
              ["board", "Board"],
              ["graph", "Graph"],
              ["tree", "Tree"],
              ["form", "Form"],
              ["prose", "Prose"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={view === k}
              className={view === k ? "on" : ""}
              data-testid={`live-view-${k}`}
              onClick={() => setView(k)}
            >
              {l}
            </button>
          ))}
        </div>
      )}
      {problems.length > 0 && (
        <details className="mn-problems" data-testid="workflow-problems">
          <summary>
            {problems.length} {problems.length === 1 ? "problem" : "problems"} in this workflow
          </summary>
          <ul>
            {problems.map((q, i) => (
              <li key={i}>{q.message}</li>
            ))}
          </ul>
        </details>
      )}
      {view !== "board" && workflow ? (
        W.docs[docName] ? (
          <WorkflowViews name={docName} view={view} />
        ) : (
          <Loading />
        )
      ) : (
        <div className="mn-live-grid" data-testid="live-board">
          <div className="mn-live-head" style={cols}>
            <span />
            {shown.map((s) => (
              <b key={s.id} data-testid={`live-col-${s.id}`}>
                {s.label}{" "}
                <small>
                  {count(s.id)} {count(s.id) === 1 ? "ticket" : "tickets"}
                  {decs(s.id) > 0 ? ` · ${decs(s.id)} ${decs(s.id) === 1 ? "decision" : "decisions"}` : ""}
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
                    .filter((c) => colOf(c) === s.id)
                    .map((c) => (
                      <CardView key={c.item.id} c={c} stepUnset={useDef && c.state !== "done" && !c.item.workflowStep} />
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
      )}
    </div>
  );
}
