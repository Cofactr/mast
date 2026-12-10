import { useEffect, useRef, useState } from "react";
import { useDomain } from "../../../api/domain";
import type { PatchOperation, ProjectWorkflow, WorkflowLibrary, WorkflowUpgradePreview } from "../../../api/generated/bridge/workflows";
import { FailLine } from "../../../acting/act";
import { applicableOverrides, workflowVersions } from "../wf/versions";
import { workflowRepository } from "../wf/store";
import { useWf } from "../wf/store";
import { editView, WorkflowViews } from "../proj/Setup";
import { tabs } from "../tabs";
import {
  changesOf,
  diffWords,
  ensureLibDoc,
  lib,
  libOf,
  LIBS,
  projectLabel,
  SPACE_NAME,
  SPACE_RULES,
  usedBy,
  baseOf,
  type Space,
} from "./library";

/** The workflows page of a space: shared rules and one plain line per workflow. Read-only in this version. */
export function LibraryPage({ space }: { space: Space }) {
  const L = lib.use();
  const rows = LIBS.filter((l) => l.space === space);
  const open = (id: string) => tabs.open(`wf:${ensureLibDoc(id)}`);
  return (
    <div className="mn-lib" data-testid="library-page" data-space={space}>
      <header className="mn-libh">
        <h2>{SPACE_NAME[space]} workflows</h2>
        <span className="grow" />
        <span className="mut">Read-only. Change workflows in Mast.</span>
      </header>
      <section className="mn-libs" data-testid="space-rules">
        <h4>Rules for everything in this space</h4>
        <ul>
          {SPACE_RULES[space].map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>
      <section className="mn-libs">
        <h4>Workflows</h4>
        <table className="mn-libt">
          <tbody>
            {rows.map((r) => {
              const used = usedBy(r.id);
              return (
                <tr
                  key={r.id}
                  data-testid={`lib-row-${r.id}`}
                  tabIndex={0}
                  onClick={() => open(r.id)}
                  onKeyDown={(e) => e.key === "Enter" && open(r.id)}
                >
                  <th>{r.name}</th>
                  <td>starts from {r.from}</td>
                  <td data-testid={`lib-version-${r.id}`}>v{L.latest[r.id]}</td>
                  <td data-testid={`lib-used-${r.id}`}>
                    {used.length === 0 ? "not used yet" : `used by ${used.length} project${used.length === 1 ? "" : "s"}`}
                  </td>
                  <td>changed {r.changed}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

/** In a project's header: which version of the workflow it is on, its own changes, and what a newer version would change. */
function PrototypeVersionLine({ pid }: { pid: string }) {
  const L = lib.use();
  useWf();
  const l = L.links[pid];
  if (!l) return null;
  const ch = changesOf(pid);
  const newer = L.latest[l.wf] > l.v;
  const open = L.open === pid;
  return (
    <span className="pj-ver" data-testid="proj-ver">
      <button
        className="pj-verb"
        data-testid="proj-version"
        aria-expanded={open}
        onClick={() => lib.setOpen(open ? null : pid)}
      >
        {projectLabel(pid)} v{l.v}
        {ch.length ? ` · ${ch.length} change${ch.length === 1 ? "" : "s"}` : ""}
      </button>
      {newer && (
        <span className="pj-vnew" data-testid="proj-newer">
          v{L.latest[l.wf]} available
        </span>
      )}
    </span>
  );
}

/** The popover under a project's header: its changes, and what the newer version changes, in plain words. */
function PrototypeProjectPrompts({ pid }: { pid: string }) {
  const L = lib.use();
  useWf();
  const l = L.links[pid];
  if (!l || L.open !== pid) return null;
  const ch = changesOf(pid);
  const to = L.latest[l.wf];
  return (
    <div className="pj-pop" data-testid="proj-changes">
      <b>
        {projectLabel(pid)} v{l.v}
      </b>
      {ch.length === 0 ? (
        <p>No changes. This project follows the workflow exactly.</p>
      ) : (
        <ul>
          {ch.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}
      {to > l.v && (
        <div data-testid="upgrade-summary">
          <b>v{to} would change</b>
          <ul>
            {diffWords(baseOf(pid), L.files[l.wf][to]).map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <p className="mut">Upgrade in Mast. Work already running keeps the steps it has passed.</p>
        </div>
      )}
      <button className="btn sm" onClick={() => lib.setOpen(null)}>
        Close
      </button>
    </div>
  );
}

/** Above a library workflow's editor. */
export function LibBanner({ id }: { id: string }) {
  const L = lib.use();
  return (
    <div className="mn-libbar" data-testid="lib-banner">
      <b>{libOf(id).label}</b>
      <span className="mut">v{L.latest[id]}</span>
      <span className="grow" />
      <span className="mut">Read-only. Change it in Mast.</span>
    </div>
  );
}

/** A library workflow in any of its four views, remembering the last one used. */
export function LibEditorViews({ name }: { name: string }) {
  const v = editView.use();
  return <WorkflowViews name={name} view={v} onView={() => {}} />;
}


export function VersionLine({ pid }: { pid: string }) {
  const domain = useDomain();
  const [workflow, setWorkflow] = useState<ProjectWorkflow | null>(null);
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [preview, setPreview] = useState<WorkflowUpgradePreview | null>(null);
  const [dropped, setDropped] = useState<PatchOperation[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const operationId = useRef("");
  const effectiveVersionId = useRef("");
  const [upgradeRequested, setUpgradeRequested] = useState<string>();
  const effectiveId = domain.core.projects[pid]?.projectWorkflow?.effectiveVersionId;
  useEffect(() => {
    if (domain.source !== "next") return;
    let active = true;
    void Promise.all([workflowRepository.project(pid), workflowRepository.library()]).then(([value, list]) => {
      if (active) { setWorkflow(value); setLibrary(list); }
    }, (reason: unknown) => { if (active) setError(reason); });
    return () => { active = false; };
  }, [pid, domain.source, effectiveId, domain.core.global.revision]);
  useEffect(() => {
    const request = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string; versionId: string }>).detail;
      if (detail.projectId !== pid) return;
      void Promise.all([workflowRepository.project(pid), workflowRepository.library()]).then(([value, list]) => {
        setWorkflow(value); setLibrary(list); setUpgradeRequested(detail.versionId);
      }, (reason: unknown) => setError(reason));
    };
    window.addEventListener("mast-workflow-upgrade-requested", request);
    return () => window.removeEventListener("mast-workflow-upgrade-requested", request);
  }, [pid]);
  useEffect(() => {
    if (!upgradeRequested || !workflow || !library) return;
    setUpgradeRequested(undefined);
    const version = library.versions.find((item) => item.id === upgradeRequested && item.workflowId === workflow.workflowId);
    if (!version) { setError("The saved workflow version is unavailable."); return; }
    void prepareUpgrade(workflow, version.id, true);
  }, [upgradeRequested, workflow, library]); // eslint-disable-line react-hooks/exhaustive-deps
  if (domain.source !== "next") return <PrototypeVersionLine pid={pid} />;
  const versions = library ? workflowVersions(library).filter((entry) => entry.version.workflowId === workflow?.workflowId) : [];
  const latest = versions.find((entry) => entry.latest);
  const current = versions.find((entry) => entry.version.id === workflow?.versionId);
  const prepareUpgrade = async (workflow: ProjectWorkflow, latestVersionId: string, draftIncludesOverrides = false) => {
    setBusy(true); setError(null); setDropped([]);
    try {
      let result: WorkflowUpgradePreview;
      const latestVersion = library?.versions.find((version) => version.id === latestVersionId);
      if (!latestVersion) throw new Error("The workflow version is unavailable.");
      const applicable = draftIncludesOverrides ? { retained: [], dropped: workflow.overrides } : applicableOverrides(latestVersion.definition, workflow.overrides);
      const removed = [...applicable.dropped];
      try { result = await workflowRepository.preview(pid, latestVersionId, applicable.retained); }
      catch (original) {
        if (!applicable.retained.length) throw original;
        const retained: PatchOperation[] = [];
        result = await workflowRepository.preview(pid, latestVersionId, retained);
        for (const operation of applicable.retained) {
          try {
            const candidate = await workflowRepository.preview(pid, latestVersionId, [...retained, operation]);
            retained.push(operation); result = candidate;
          } catch { removed.push(operation); }
        }
      }
      operationId.current = crypto.randomUUID();
      effectiveVersionId.current = crypto.randomUUID();
      setDropped(removed); setPreview(result);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!preview || !preview.current) return;
    setBusy(true); setError(null);
    try {
      const result = await workflowRepository.selectProject(pid, preview.current.effectiveVersionId, preview.proposed.versionId, preview.proposed.overrides, effectiveVersionId.current, operationId.current);
      if (result.status !== "done") throw new Error("The workflow was not updated.");
      setWorkflow(await workflowRepository.project(pid)); setPreview(null);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div className="pj-ver" data-testid="proj-ver">
    <button className="pj-verb" onClick={() => tabs.open("library:all")}>{workflow ? `${current?.label ?? "Workflow"} · ${workflow.overrides.length} project changes` : error ? "Workflow unavailable" : "Loading workflow…"}</button>
    {latest && workflow && current && latest.number > current.number && <button disabled={busy} onClick={() => void prepareUpgrade(workflow, latest.version.id)}>Use latest version (v{latest.number})</button>}
    <FailLine error={error} />
    {preview && <div role="dialog" aria-label="Preview workflow upgrade" data-testid="workflow-upgrade-preview">
      <h3>Changes</h3>
      <ul>{Object.entries(preview.proposed.effectiveDefinition.nodes).map(([id, node]) => {
        const previous = preview.current?.effectiveDefinition.nodes[id];
        if (!node || JSON.stringify(previous) === JSON.stringify(node)) return null;
        return <li key={id}>{previous ? `Changes ${previous.title}` : `Adds ${node.title}`}</li>;
      })}{Object.entries(preview.current?.effectiveDefinition.nodes ?? {}).map(([id, node]) => !preview.proposed.effectiveDefinition.nodes[id] && node ? <li key={id}>Removes {node.title}</li> : null)}</ul>
      <p>New runs only</p>
      {dropped.length > 0 && <><p>Overrides will be removed</p><ul>{dropped.map((operation, index) => <li key={`${operation.path}-${index}`}>{operation.op} {operation.path}</li>)}</ul></>}
      <button disabled={busy} onClick={() => void confirm()}>Confirm upgrade</button>{" "}<button disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
    </div>}
  </div>;
}
export function ProjectPrompts({ pid }: { pid: string }) {
  const domain = useDomain();
  return domain.source === "next" ? null : <PrototypeProjectPrompts pid={pid} />;
}
