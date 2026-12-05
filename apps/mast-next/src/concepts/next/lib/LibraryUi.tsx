import { useEffect, useState } from "react";
import { useDomain } from "../../../api/domain";
import type { ProjectWorkflow } from "../../../api/generated/bridge/workflows";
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
        title="What is different from the workflow"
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
  const [error, setError] = useState(false);
  useEffect(() => {
    if (domain.source !== "next") return;
    let active = true;
    void workflowRepository.project(pid).then((value) => { if (active) setWorkflow(value); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [pid, domain.source]);
  if (domain.source !== "next") return <PrototypeVersionLine pid={pid} />;
  return <span className="pj-ver" data-testid="proj-ver">
    <button className="pj-verb" onClick={() => tabs.open("library:all")}>{workflow ? `Workflow · ${workflow.overrides.length} project changes` : error ? "Workflow unavailable" : "Loading workflow…"}</button>
  </span>;
}
export function ProjectPrompts({ pid }: { pid: string }) {
  const domain = useDomain();
  return domain.source === "next" ? null : <PrototypeProjectPrompts pid={pid} />;
}
