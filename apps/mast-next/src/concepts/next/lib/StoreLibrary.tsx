import { useEffect, useRef, useState } from "react";
import { nextApi } from "../../../api/engine";
import { useDomain } from "../../../api/domain";
import { FailLine } from "../../../acting/act";
import type { WorkflowVersion } from "../../../api/generated/WorkflowVersion";
import type { ProjectWorkflow, WorkflowLibrary, WorkflowUpgradePreview } from "../../../api/generated/bridge/workflows";
import { wf, workflowRepository } from "../wf/store";
import { tabs } from "../tabs";
import { versionsByWorkflow } from "./libraryIndex";
import { workflowVersions } from "../wf/versions";
import { GraphEditor } from "../wf/GraphEditor";
import { toWfFile } from "../../../workflow/adapter";
import type { Definition } from "../../../workflow";

/** Workflows and immutable versions in Mast Next's store. */
export function StoreLibraryPage({ initialVersionId = "" }: { initialVersionId?: string } = {}) {
  const domain = useDomain();
  const projects = Object.values(domain.core.projects);
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [projectId, setProjectId] = useState("");
  const [versionId, setVersionId] = useState(initialVersionId);
  const [current, setCurrent] = useState<ProjectWorkflow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<WorkflowUpgradePreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [editing, setEditing] = useState<WorkflowVersion>();
  const attempts = useRef(new Map<string, string>());
  const change = async (id: string, version: boolean, archived: boolean | null, name: string) => {
    const key = `${version}:${id}:${archived}`;
    const operationId = attempts.current.get(key) ?? crypto.randomUUID();
    attempts.current.set(key, operationId); setError(null);
    try {
      const result = await nextApi.itemAction(archived === null ? { type: "deleteWorkflow", id, version, operationId } : { type: "setWorkflowArchived", id, archived, version, operationId });
      if (result.status === "confirmationRequired") { setConfirmation(key); return; }
      attempts.current.delete(key); setConfirmation(""); setLibrary(await workflowRepository.library());
      if (archived === null) window.dispatchEvent(new CustomEvent("mast-workflow-deleted", { detail: { id, name, version } }));
    } catch (reason) { setError(reason); }
  };
  useEffect(() => {
    if (domain.source !== "next") return;
    const reload = () => { void workflowRepository.library().then(setLibrary, (reason: unknown) => setError(reason)); };
    reload(); window.addEventListener("mast-workflow-library-changed", reload);
    return () => window.removeEventListener("mast-workflow-library-changed", reload);
  }, [domain.source]);
  useEffect(() => {
    let active = true;
    setCurrent(null); setLoaded(false); setPreview(null);
    if (domain.source === "next" && projectId) void workflowRepository.project(projectId).then((result) => { if (active) { setCurrent(result); setLoaded(true); } }, (reason: unknown) => { if (active) setError(reason); });
    return () => { active = false; };
  }, [projectId, domain.source]);
  const versionsById: ReadonlyMap<string, WorkflowVersion[]> = library ? versionsByWorkflow(library) : new Map();
  const archivedWorkflows = new Set(library?.archivedWorkflows ?? []);
  const archivedVersions = new Set(library?.archivedVersions ?? []);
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
  if (editing) return <GraphEditor key={editing.id} file={toWfFile(editing.definition as unknown as Definition)} workflowId={editing.workflowId} displayName={library?.workflows.find((workflow) => workflow.id === editing.workflowId)?.name ?? "Workflow"} tabId="library:all" onClose={() => setEditing(undefined)} />;
  return <div className="mn-lib" data-testid="library-page" data-space="all">
    <header className="mn-libh"><h2>Workflows</h2><button onClick={() => wf.dialog(true)}>New workflow</button><button aria-pressed={showArchived} onClick={() => setShowArchived(!showArchived)}>{showArchived ? "Show active workflows" : "Archived"}</button></header>
    <FailLine error={error} />
    {!library ? <p>Loading workflows…</p> : <>
      {library.workflows.length === 0 ? <p data-testid="lib-empty">No workflows</p> : <table className="mn-libt"><tbody>
        {library.workflows.filter((workflow) => archivedWorkflows.has(workflow.id) === showArchived || (showArchived && (versionsById.get(workflow.id) ?? []).some((version) => archivedVersions.has(version.id)))).map((workflow) => <tr key={workflow.id} data-testid={`lib-row-${workflow.id}`}>
          <th>{workflow.name}</th><td>
            <button onClick={() => { const version = versionsById.get(workflow.id)?.filter((item) => !archivedVersions.has(item.id)).at(-1); if (version) setEditing(version); }}>Edit workflow</button>
            <button onClick={() => void change(workflow.id, false, !archivedWorkflows.has(workflow.id), workflow.name)}>{archivedWorkflows.has(workflow.id) ? "Unarchive workflow" : "Archive workflow"}</button>
            <button onClick={() => void change(workflow.id, false, null, workflow.name)}>{confirmation === `false:${workflow.id}:null` ? "Press again to delete workflow" : "Delete workflow"}</button>
            <ul>{(versionsById.get(workflow.id) ?? []).filter((version) => archivedVersions.has(version.id) === showArchived || archivedWorkflows.has(workflow.id)).map((version) => <li key={version.id} data-testid={`lib-version-${version.id}`}>
              {version.id} <button onClick={() => wf.openStored(workflow.name, toWfFile(version.definition as unknown as Definition), workflow.id, version.layout?.positions as Record<string, { x: number; y: number }> | undefined)}>Open file</button> <button onClick={() => void change(version.id, true, !archivedVersions.has(version.id), `${workflow.name} (${version.id})`)}>{archivedVersions.has(version.id) ? "Unarchive version" : "Archive version"}</button>
              <button onClick={() => setEditing(version)}>Edit version</button>
              <button onClick={() => void change(version.id, true, null, `${workflow.name} (${version.id})`)}>{confirmation === `true:${version.id}:null` ? "Press again to delete version" : "Delete version"}</button>
            </li>)}</ul>
          </td><td>{projects.filter((project) => project.project.workflowId === workflow.id).map((project) => <button key={project.project.id} onClick={() => tabs.open(`project:${project.project.id}`)}>{project.project.name}</button>)}</td>
        </tr>)}
      </tbody></table>}
      <section className="mn-libs"><h4>Attach or upgrade a project</h4>
        <label>Project <select value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">Choose a project</option>{projects.map((project) => <option key={project.project.id} value={project.project.id}>{project.project.name}</option>)}</select></label>{" "}
        <label>Workflow version <select value={versionId} onChange={(event) => { setVersionId(event.target.value); setPreview(null); }}><option value="">Choose a version</option>{workflowVersions(library).filter(({ version }) => !archivedVersions.has(version.id) && !(library.archivedWorkflows ?? []).includes(version.workflowId)).map(({ version, label }) => <option key={version.id} value={version.id}>{label}</option>)}</select></label>{" "}
        <button disabled={!loaded || !versionId || busy} onClick={() => void showPreview()}>Preview</button>
        {preview && <div role="dialog" aria-label="Preview workflow upgrade">
          <h4>Changes</h4>
          <ul>{Object.entries(preview.proposed.effectiveDefinition.nodes).map(([id, node]) => {
            const previous = preview.current?.effectiveDefinition.nodes[id];
            if (!node || JSON.stringify(previous) === JSON.stringify(node)) return null;
            return <li key={id}>{previous ? `Changes ${previous.title}` : `Adds ${node.title}`}</li>;
          })}{Object.entries(preview.current?.effectiveDefinition.nodes ?? {}).map(([id, node]) => !preview.proposed.effectiveDefinition.nodes[id] && node ? <li key={id}>Removes {node.title}</li> : null)}</ul>
          <p>Pinned runs: {preview.pinnedRuns.length} · Affected tickets: {preview.affectedTickets.length}</p>
          <ul>{preview.pinnedRuns.map((run) => <li key={run.runId}>{run.ticketId ?? run.runId}: {run.state}</li>)}</ul><button disabled={busy} onClick={() => void attach()}>Attach version</button> <button onClick={() => setPreview(null)}>Cancel</button></div>}
      </section>
    </>}
  </div>;
}
