import { useEffect, useState } from "react";
import { useDomain } from "../../../api/domain";
import { FailLine, ReadOnlyNotice } from "../../../acting/act";
import type { ProjectWorkflow, WorkflowLibrary, WorkflowUpgradePreview } from "../../../api/generated/bridge/workflows";
import { wf, workflowRepository } from "../wf/store";
import { tabs } from "../tabs";

/** Workflows and immutable versions in Mast Next's store. */
export function StoreLibraryPage() {
  const domain = useDomain();
  const projects = Object.values(domain.core.projects);
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [projectId, setProjectId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [current, setCurrent] = useState<ProjectWorkflow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<WorkflowUpgradePreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (domain.source === "next") void workflowRepository.library().then(setLibrary, (reason: unknown) => setError(reason)); }, [domain.source]);
  useEffect(() => {
    let active = true;
    setCurrent(null); setLoaded(false); setPreview(null);
    if (domain.source === "next" && projectId) void workflowRepository.project(projectId).then((result) => { if (active) { setCurrent(result); setLoaded(true); } }, (reason: unknown) => { if (active) setError(reason); });
    return () => { active = false; };
  }, [projectId, domain.source]);
  const showPreview = async () => {
    if (!loaded || !versionId) return;
    setBusy(true); setError(null);
    try {
      const version = library?.versions.find((entry) => entry.id === versionId);
      setPreview(await workflowRepository.preview(projectId, versionId, current && version?.workflowId === current.workflowId ? current.overrides : []));
    }
    catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  const attach = async () => {
    if (!loaded || !preview) return;
    setBusy(true); setError(null);
    try {
      const result = await workflowRepository.selectProject(projectId, current?.effectiveVersionId ?? null, versionId, preview.proposed.overrides, crypto.randomUUID(), crypto.randomUUID());
      if (result.status !== "done") throw new Error("The workflow was not attached.");
      setCurrent(await workflowRepository.loadProject(projectId, `project-workflow:${projectId}`)); setPreview(null);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div className="mn-lib" data-testid="library-page" data-space="all">
    <header className="mn-libh"><h2>Workflows</h2><button onClick={() => wf.dialog(true)}>New workflow</button></header>
    <FailLine error={error} />
    {!library ? <p>Loading workflows…</p> : <>
      {library.workflows.length === 0 ? <p data-testid="lib-empty">No workflows in the store yet.</p> : <table className="mn-libt"><tbody>
        {library.workflows.map((workflow) => <tr key={workflow.id} data-testid={`lib-row-${workflow.id}`}>
          <th>{workflow.name}</th><td>{library.versions.filter((version) => version.workflowId === workflow.id).length} versions</td>
          <td>{projects.filter((project) => project.project.workflowId === workflow.id).map((project) => <button key={project.project.id} onClick={() => tabs.open(`project:${project.project.id}`)}>{project.project.name}</button>)}</td>
        </tr>)}
      </tbody></table>}
      <section className="mn-libs"><h4>Attach or upgrade a project</h4><ReadOnlyNotice doing="attach a workflow" />
        <label>Project <select value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">Choose a project</option>{projects.map((project) => <option key={project.project.id} value={project.project.id}>{project.project.name}</option>)}</select></label>{" "}
        <label>Workflow version <select value={versionId} onChange={(event) => { setVersionId(event.target.value); setPreview(null); }}><option value="">Choose a version</option>{library.versions.map((version) => <option key={version.id} value={version.id}>{library.workflows.find((workflow) => workflow.id === version.workflowId)?.name ?? version.workflowId} · {version.id}</option>)}</select></label>{" "}
        <button disabled={!loaded || !versionId || busy} onClick={() => void showPreview()}>Preview</button>
        {preview && <div role="dialog" aria-label="Preview workflow upgrade">
          <h4>Changes</h4>
          <ul>{Object.entries(preview.proposed.effectiveDefinition.nodes).map(([id, node]) => {
            const previous = preview.current?.effectiveDefinition.nodes[id];
            if (!node || JSON.stringify(previous) === JSON.stringify(node)) return null;
            return <li key={id}>{previous ? `Changes ${previous.title}` : `Adds ${node.title}`}</li>;
          })}{Object.entries(preview.current?.effectiveDefinition.nodes ?? {}).map(([id, node]) => !preview.proposed.effectiveDefinition.nodes[id] && node ? <li key={id}>Removes {node.title}</li> : null)}</ul>
          <p>{preview.pinnedRuns.length} runs keep their pinned workflow. {preview.affectedTickets.length} other tickets use the selected version on their next run.</p>
          <ul>{preview.pinnedRuns.map((run) => <li key={run.runId}>{run.ticketId ?? run.runId}: {run.state}</li>)}</ul><button disabled={busy} onClick={() => void attach()}>Attach version</button> <button onClick={() => setPreview(null)}>Cancel</button></div>}
      </section>
    </>}
  </div>;
}
