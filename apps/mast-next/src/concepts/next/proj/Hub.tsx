import { ItemActions } from "../../../acting/ItemActions";
import { projectOf, useDomain } from "../../../api/domain";
import { boardKeys, focusOnOpen } from "../../../acting/boardKeys";
import { ProjectPrompts, VersionLine } from "../lib/LibraryUi";
import { go, useSearch } from "../../nav";
import { WfEditor } from "../wf/Editor";
import { useWf } from "../wf/store";
import { Coordinator, BoardView } from "./Views";
import { editView, VIEWS, viewOf, WorkflowViews } from "./Setup";
import { useProject } from "./mock";
import { NewChatOnPlan, PlannerLink, PlanChangeFeed } from "./Planning";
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

/** The Northwind project, shown several ways so the choice can be made by clicking. */
export function ProjectHub({ onOpenAsk, pid }: { onOpenAsk: (id: string) => void; pid: string }) {
  const domain = useDomain();
  const meta = projectOf(domain, pid);
  const PROJECT = meta?.name ?? pid;
  const doc = meta?.workflowDoc ?? pid;
  const q = new URLSearchParams(useSearch());
  const setupParam = q.get("setup");
  const mode = setupParam !== null ? "setup" : "watch";
  const view = watchOf(q.get("wf"));
  const setup = setupOf(setupParam);
  const { p } = useProject(pid);
  const W = useWf();
  const edit = false;
  return (
    <div
      className="pj"
      data-testid="project-hub"
      data-mode={mode}
      data-view={mode === "watch" ? view : setup}
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={boardKeys}
    >
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title" title="A Northwind project. It starts from a Linear project, and its brief is the Human Doc.">
            {PROJECT}
          </h2>
          <VersionLine pid={pid} />
        </div>
        {!(mode === "watch" && view === "graph") && <Coordinator text={W.docs[doc]?.good.orchestrator} />}
        <span className="grow" />
        <PlannerLink pid={pid} />
        <NewChatOnPlan pid={pid} />
        <ItemActions projectId={pid} label={`Actions for ${PROJECT}`} />
        {p.need > 0 && (
          <span className="pj-need" data-testid="project-need">
            {p.need} {p.need === 1 ? "decision" : "decisions"}
          </span>
        )}
      </header>
      <div className="pj-switch">
        <div className="pjseg" role="tablist" aria-label="View">
          {WATCH.map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={mode === "watch" && view === k}
              className={mode === "watch" && view === k ? "on" : ""}
              data-testid={`wf-${k}`}
              onClick={() => go({ wf: k, setup: null, project: domain.source === "next" ? pid : null }, true)}
            >
              {l}
            </button>
          ))}
          {SETUP.filter(([k]) => k !== "graph").map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={mode === "setup" && setup === k}
              className={mode === "setup" && setup === k ? "on" : ""}
              data-testid={`setupsw-${k}`}
              onClick={() => {
                editView.set(k);
                go({ setup: k, wf: null, project: domain.source === "next" ? pid : null }, true);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <span className="grow" />
      </div>
      <ProjectPrompts pid={pid} />
      <div className="pj-body">
        {mode === "watch" && view === "board" && !p.started && domain.source !== "next" && (
          <div className="pj-start" data-testid="start-card">
            <h3>Start from a Linear project</h3>
            <dl>
              <dt>Linear project</dt>
              <dd>Supplier quote import</dd>
              <dt>Workflow</dt>
              <dd>Northwind project</dd>
            </dl>
            <p className="mut">Start it in Mast. It will appear here once its plan is approved.</p>
          </div>
        )}
        {mode === "watch" && view === "board" && <PlanChangeFeed pid={pid} />}
        {mode === "watch" && view === "board" && (p.started || domain.source === "next") && <BoardView onOpen={onOpenAsk} pid={pid} />}
        {mode === "watch" && view === "graph" && (
          <div className={`pj-graph${edit ? "" : " view"}`} data-testid="view-graph" data-edit={edit}>
            {W.docs[doc] ? <WfEditor name={doc} onOpenAsk={onOpenAsk} viewOnly={!edit} /> : null}
          </div>
        )}
        {mode === "setup" && <WorkflowViews name={doc} view={setup} projectId={pid} onOpenAsk={onOpenAsk} />}
      </div>
    </div>
  );
}
