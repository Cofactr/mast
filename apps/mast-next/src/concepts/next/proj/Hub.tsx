import { useEffect } from "react";
import { ensureDefs } from "./defs";
import { ProjectPrompts, VersionLine } from "../lib/LibraryUi";
import { changesOf, lib } from "../lib/library";
import { hubEdit } from "./editstate";
import { go, useSearch } from "../../nav";
import { WfEditor } from "../wf/Editor";
import { wf, useWf } from "../wf/store";
import { Coordinator, BoardView } from "./Views";
import { editView, VIEWS, viewOf, WorkflowViews } from "./Setup";
import { useProject } from "./mock";
import { startQuotes } from "../walk/events";
import { PROJECTS } from "./sim";
import "./proj.css";

export const WATCH = [
  ["board", "Board"],
  ["graph", "Graph"],
] as const;
export const SETUP = VIEWS;
type W = (typeof WATCH)[number][0];
type S = (typeof SETUP)[number][0];
const watchOf = (v: string | null): W => (WATCH.some(([k]) => k === v) ? (v as W) : "board");
const setupOf = (v: string | null): S => viewOf(v) ?? editView.get();
/** URL params that open the project view: ?wf=board|moments|tree|graph and ?setup=tree|form|prose. */
export const projectParams = (search: string) => {
  const q = new URLSearchParams(search);
  return q.has("wf") || q.has("setup");
};

/** The Cofactr project, shown several ways so the choice can be made by clicking. */
export function ProjectHub({ onOpenAsk, pid = "warehouse" }: { onOpenAsk: (id: string) => void; pid?: string }) {
  const isWh = pid === "warehouse";
  const PROJECT = PROJECTS[pid].name;
  const doc = PROJECTS[pid].doc;
  const q = new URLSearchParams(useSearch());
  const setupParam = q.get("setup");
  const mode = setupParam !== null ? "setup" : "watch";
  const view = watchOf(q.get("wf"));
  const setup = setupOf(setupParam);
  const { p } = useProject(pid);
  const W = useWf();
  const edit = hubEdit.use();
  const setEdit = hubEdit.set;
  useEffect(() => {
    ensureDefs();
  }, [pid]);
  return (
    <div className="pj" data-testid="project-hub" data-mode={mode} data-view={mode === "watch" ? view : setup}>
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title" title="A Cofactr project. It starts from a Linear project, and its brief is the Human Doc.">
            {PROJECT}
          </h2>
          <VersionLine pid={pid} />
        </div>
        {!(mode === "watch" && view === "graph") && <Coordinator text={W.docs[doc]?.good.orchestrator} />}
        <span className="grow" />
        {p.need > 0 && (
          <span className="pj-need" data-testid="project-need">
            {p.need} need{p.need === 1 ? "s" : ""} you
          </span>
        )}
      </header>
      <div className="pj-switch">
        <div className="pjseg" role="tablist" aria-label="Watch the run">
          <span className="pjlab">Watch the run</span>
          {WATCH.map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={mode === "watch" && view === k}
              className={mode === "watch" && view === k ? "on" : ""}
              data-testid={`wf-${k}`}
              onClick={() => go({ wf: k, setup: null }, true)}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="pjseg" role="tablist" aria-label="Set it up">
          <span className="pjlab">Set it up</span>
          {SETUP.map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={mode === "setup" && setup === k}
              className={mode === "setup" && setup === k ? "on" : ""}
              data-testid={`setupsw-${k}`}
              onClick={() => {
                editView.set(k);
                go({ setup: k, wf: null }, true);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <span className="grow" />
        {mode === "watch" && view === "graph" && (
          <button
            className="pj-edit"
            data-testid="wf-edit-toggle"
            aria-pressed={edit}
            onClick={() => {
              if (edit && changesOf(pid).length) lib.setPrompt(pid);
              setEdit(!edit);
            }}
          >
            {edit ? "Done editing" : "Edit"}
          </button>
        )}
      </div>
      <ProjectPrompts pid={pid} />
      <div className="pj-body">
        {mode === "watch" && view === "board" && !p.started && (
          <div className="pj-start" data-testid="start-card">
            <h3>Start from a Linear project</h3>
            <dl>
              <dt>Linear project</dt>
              <dd>Supplier quote import</dd>
              <dt>Workflow</dt>
              <dd>Cofactr project</dd>
            </dl>
            <button className="btn primary" data-testid="start-project" onClick={startQuotes}>
              Start
            </button>
          </div>
        )}
        {mode === "watch" && view === "board" && p.started && <BoardView onOpen={onOpenAsk} pid={pid} />}
        {mode === "watch" && view === "graph" && (
          <div className={`pj-graph${edit ? "" : " view"}`} data-testid="view-graph" data-edit={edit}>
            {W.docs[doc] ? <WfEditor name={doc} onOpenAsk={onOpenAsk} viewOnly={!edit} /> : null}
          </div>
        )}
        {mode === "setup" && <WorkflowViews name={doc} view={setup} onOpenAsk={onOpenAsk} />}
      </div>
    </div>
  );
}
