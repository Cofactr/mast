import { ItemActions } from "../../../acting/ItemActions";
import { useState } from "react";
import { projectOf, useDomain } from "../../../api/domain";
import { boardKeys, focusOnOpen } from "../../../acting/boardKeys";
import { ProjectPrompts, VersionLine } from "../lib/LibraryUi";
import { go, useSearch } from "../../nav";
import { WfEditor } from "../wf/Editor";
import { useWf, workflowRepository } from "../wf/store";
import { GraphEditor } from "../wf/GraphEditor";
import { toWfFile } from "../../../workflow/adapter";
import type { Definition } from "../../../workflow";
import type { WfFile } from "../wf/schema";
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
  const PROJECT = meta?.name ?? "Project";
  const doc = meta?.workflowDoc ?? pid;
  const q = new URLSearchParams(useSearch());
  const setupParam = q.get("setup");
  const mode = setupParam !== null ? "setup" : "watch";
  const view = watchOf(q.get("wf"));
  const setup = setupOf(setupParam);
  const { p } = useProject(pid);
  const W = useWf();
  const [draft, setDraft] = useState<{ file: WfFile; workflowId: string }>();
  const [editError, setEditError] = useState("");
  const edit = !!draft;
  const startEdit = async () => {
    try {
      const selected = await workflowRepository.project(pid);
      if (!selected) throw new Error("Attach a workflow first.");
      setDraft({ file: toWfFile(selected.effectiveDefinition as unknown as Definition), workflowId: selected.workflowId });
      setEditError("");
    } catch (reason) { setEditError(String(reason)); }
  };
  return (
    <div
      className="pj"
      data-testid="project-hub"
      data-mode={mode}
      data-view={mode === "watch" ? view : setup}
      tabIndex={-1}
      ref={focusOnOpen}
      onKeyDown={(event) => {
        if (mode === "watch" && view === "graph" && !edit && event.key.toLowerCase() === "e" && !(event.target as HTMLElement).matches("input,textarea,select") && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); void startEdit(); return; }
        boardKeys(event);
      }}
    >
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title">
            {PROJECT}
          </h2>
          <VersionLine pid={pid} />
        </div>
        {!(mode === "watch" && view === "graph") && <Coordinator text={domain.source === "next" ? undefined : W.docs[doc]?.good.orchestrator} pid={pid} />}
        <span className="grow" />
        {mode === "watch" && view === "graph" && !edit && <button data-testid="graph-edit" onClick={() => void startEdit()}>Edit</button>}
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
      {editError && <p role="alert">{editError}</p>}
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
            {draft ? <GraphEditor file={draft.file} workflowId={draft.workflowId} projectId={pid} displayName={PROJECT} tabId={`project:${pid}`} onClose={() => setDraft(undefined)} /> : W.docs[doc] ? <WfEditor name={doc} onOpenAsk={onOpenAsk} viewOnly /> : null}
          </div>
        )}
        {mode === "setup" && <WorkflowViews name={doc} view={setup} projectId={pid} onOpenAsk={onOpenAsk} />}
      </div>
    </div>
  );
}
