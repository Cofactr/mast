import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { FolderInput, rememberFolder } from "../../../acting/FolderInput";
import { nextApi } from "../../../api/engine";
import { useEscapeLayer } from "../../../escape";
import { Icon } from "../../../ui";
import { PRESETS, serialize } from "./schema";
import { useDomain } from "../../../api/domain";
import { toWfFile } from "../../../workflow/adapter";
import type { Definition as EditorDefinition } from "../../../workflow";
import { definitionPatch } from "./patch";
import { workflowVersions } from "./versions";
import { useWf, wf, workflowRepository } from "./store";
import { FailLine } from "../../../acting/act";
import type { ProjectWorkflow, WorkflowUpgradePreview, WorkflowLibrary } from "../../../api/generated/bridge/workflows";

/** "New workflow": pick a preset (copied into the project, so it stays editable) or start blank. */
export function NewWorkflowDialog() {
  const { dialog, docs } = useWf();
  const domain = useDomain();
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const creation = useRef({ workflowId: crypto.randomUUID(), versionId: crypto.randomUUID(), operationId: crypto.randomUUID() });
  useEffect(() => {
    if (dialog.open && domain.source === "next") void workflowRepository.library().then(setLibrary, (reason: unknown) => setError(reason));
  }, [dialog.open, domain.source]);
  const createStored = async (presetId?: string, versionId?: string) => {
    if (!name.trim()) { setError("Enter a workflow name."); return; }
    setBusy(true); setError("");
    try {
      const source = versionId ? library?.versions.find((version) => version.id === versionId) : undefined;
      const preset = PRESETS.find((entry) => entry.id === presetId);
      const file = source ? toWfFile(source.definition as unknown as EditorDefinition) : preset?.file;
      if (!file) throw new Error("Workflow template not found.");
      const definitionFile = { ...structuredClone(file), name: name.trim(), title: name.trim() };
      const inspected = await workflowRepository.inspect(serialize(definitionFile));
      if (!inspected.definition || inspected.problems.length) throw new Error(inspected.problems.map((problem) => problem.message).join("; ") || "Invalid workflow.");
      const { workflowId, versionId: createdVersionId, operationId } = creation.current;
      const result = await nextApi.workflowAction({ type: "create", workflow: { id: workflowId, name: name.trim() }, version: { id: createdVersionId, workflowId, definition: inspected.definition, layout: source?.layout ?? null }, operationId });
      if (result.status !== "done") throw new Error("Workflow creation was not completed.");
      wf.openStored(name.trim(), toWfFile(inspected.definition as unknown as EditorDefinition), workflowId);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  const [name, setName] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (dialog.open) {
      creation.current = { workflowId: crypto.randomUUID(), versionId: crypto.randomUUID(), operationId: crypto.randomUUID() };
      setName("");
      setError("");
      ref.current?.focus();
    }
  }, [dialog.open]);
  if (!dialog.open) return null;
  return (
    <div
      className={`nw-back${dialog.highlight ? " chap" : ""}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) wf.dialog(false);
      }}
    >
      <div
        className="nw"
        ref={ref}
        role="dialog"
        aria-label="New workflow"
        data-testid="new-dialog"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            wf.dialog(false);
          }
        }}
      >
        <header>
          <b>New workflow</b>
          <span className="mut">
            {domain.source === "next" ? "Choose a workflow" : <>Each template is copied into <code>.mast/workflows/</code>, so you can edit your copy.</>}
          </span>
          <span className="grow" />
          <button className="mn-ib" aria-label="Close" onClick={() => wf.dialog(false)}>
            <Icon n="x" />
          </button>
        </header>
        <label className="nw-name">
          {domain.source === "next" ? "Name" : "File name"}{" "}
          <input
            value={name}
            placeholder="(template name)"
            data-testid="new-name"
            onChange={(e) => setName(domain.source === "next" ? e.target.value : e.target.value.replace(/[^a-z0-9-]/gi, "-").toLowerCase())}
            onKeyDown={(e) => e.stopPropagation()}
          />
          {domain.source !== "next" && <code>.json</code>}
        </label>
        <FailLine error={error} />
        <div className="nw-grid">
          {domain.source === "next" && library && workflowVersions(library).map(({ version, label }) => <button key={version.id} disabled={busy} onClick={() => void createStored(undefined, version.id)}><b>{label}</b><span>Library workflow</span></button>)}
          {PRESETS.filter((p) => domain.source !== "next" || p.id === "blank").map((p) => (
            <button
              key={p.id}
              className={`nw-tile${dialog.highlight === p.id ? " hi" : ""}`}
              data-testid={`preset-${p.id}`}
              disabled={busy}
              onClick={() => domain.source === "next" ? void createStored(p.id) : wf.create(p.id, name || undefined)}
            >
              <b>{p.name}</b>
              <span>{p.blurb}</span>
              <small>
                {Object.keys(p.file.nodes).length} steps · starts{" "}
                {(
                  {
                    ticket: "from a Linear ticket",
                    linear: "from a Linear project",
                    webhook: "from a webhook",
                    queue: "from a queue",
                    manual: "by hand",
                    schedule: "on a schedule",
                  } as Record<string, string>
                )[p.file.trigger.kind] ?? p.file.trigger.kind}
                {p.id !== "blank" && p.file.name in docs ? " Named copy" : ""}
              </small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export interface Cmd {
  id: string;
  label: string;
  hint?: string;
  /** Listed only when something is typed. */
  hidden?: boolean;
  /** Waiting, Recent or Everything else; rows of the same group sit together under one heading. */
  group?: string;
  /** Maximum rendered matches in this group; narrow the search to find the rest. */
  groupLimit?: number;
  dot?: "waiting" | "working" | "idle";
  /** Grey text after the label, such as the project. */
  meta?: string;
  /** Grey text on the right, such as how long ago. */
  age?: string;
  run: () => void;
}
/** ⌘K command palette. */
const GROUPS = ["Waiting", "Recent", "Everything else"];
const rank = (c: Cmd) => GROUPS.indexOf(c.group ?? "Everything else");
export function Palette({
  cmds,
  onClose,
  initial = "",
  extra,
}: {
  cmds: Cmd[];
  onClose: () => void;
  initial?: string;
  /** Rows under the commands that depend on what is typed, such as workspace search. */
  extra?: (query: string) => React.ReactNode;
}) {
  const [q, setQ] = useState(initial);
  const [i, setI] = useState(0);
  useEscapeLayer(onClose);
  const list = useMemo(
    () => {
      const groupCounts = new Map<string, number>();
      return cmds
        .filter((c) => (q || !c.hidden) && (c.label + " " + (c.hint ?? "") + " " + (c.meta ?? "")).toLowerCase().includes(q.toLowerCase()))
        .map((c, n) => ({ c, n }))
        .sort((a, b) => rank(a.c) - rank(b.c) || a.n - b.n)
        .map((x) => x.c)
        .filter((command) => {
          if (!command.group || !command.groupLimit) return true;
          const count = groupCounts.get(command.group) ?? 0;
          groupCounts.set(command.group, count + 1);
          return count < command.groupLimit;
        });
    },
    [cmds, q],
  );
  const go = (c?: Cmd) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div
      className="nw-back top"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pal" role="dialog" aria-label="Command palette" data-testid="palette">
        <input
          autoFocus
          value={q}
          placeholder="Type a command…"
          data-testid="palette-input"
          role={list.length ? "combobox" : undefined}
          aria-expanded={list.length ? true : undefined}
          aria-controls={list.length ? "pal-list" : undefined}
          aria-activedescendant={list.length ? `pal-${i}` : undefined}
          aria-label="Search commands, chats and projects"
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setI((n) => Math.min(list.length - 1, n + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setI((n) => Math.max(0, n - 1));
            } else if (e.ctrlKey && e.key === "n") {
              e.preventDefault();
              setI((n) => Math.min(list.length - 1, n + 1));
            } else if (e.ctrlKey && e.key === "p") {
              e.preventDefault();
              setI((n) => Math.max(0, n - 1));
            } else if (e.key === "Enter") go(list[i]);
          }}
        />
        {list.length > 0 && (
          <ul role="listbox" aria-label="Commands" id="pal-list" tabIndex={0}>
            {list.map((c, n) => (
              <Fragment key={c.id}>
                {(n === 0 || (list[n - 1].group ?? "Everything else") !== (c.group ?? "Everything else")) && (
                  <li
                    className="grp"
                    role="presentation"
                    aria-hidden="true"
                    data-testid={`group-${(c.group ?? "Everything else").replace(/\s+/g, "-")}`}
                  >
                    {c.group ?? "Everything else"}
                  </li>
                )}
                <li
                  role="option"
                  id={`pal-${n}`}
                  aria-selected={n === i}
                  className={n === i ? "on" : ""}
                  data-testid={`cmd-${c.id}`}
                  onMouseEnter={() => setI(n)}
                  onClick={() => go(c)}
                >
                  {c.dot && <i className={`mn-pd ${c.dot}`} />}
                  <span>{c.label}</span>
                  {c.meta && <small>{c.meta}</small>}
                  {c.hint && <small>{c.hint}</small>}
                  {c.age && <em>{c.age}</em>}
                </li>
              </Fragment>
            ))}
          </ul>
        )}
        {list.length === 0 && (
          <p className="none" role="status">
            {extra ? "No matching commands" : "No match"}
          </p>
        )}
        {extra?.(q)}
      </div>
    </div>
  );
}

/** Save a project draft as an override or promote it to a shared version. */
export function ProjectWorkflowControls({ projectId, name, onReady }: { projectId: string; name: string; onReady: (ready: boolean) => void }) {
  const docs = useWf().docs;
  const effectiveVersionId = useDomain().core.projects[projectId]?.projectWorkflow?.effectiveVersionId;
  const [selected, setSelected] = useState<ProjectWorkflow | null>(null);
  const [preview, setPreview] = useState<WorkflowUpgradePreview | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [choice, setChoice] = useState<"local" | "shared">("local");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setSelected(null); onReady(false);
    void workflowRepository.loadProject(projectId, name).then((value) => { if (active) { setSelected(value); onReady(!!value); } }, (reason: unknown) => { if (active) setError(reason); });
    return () => { active = false; };
  }, [projectId, name, onReady, effectiveVersionId]);
  const draft = docs[name];
  const prepare = async (mode: "local" | "shared") => {
    if (!draft || !selected) return;
    setBusy(true); setError(null);
    try {
      const inspection = await workflowRepository.inspect(draft.text);
      if (!inspection.definition || inspection.problems.length) {
        setError(inspection.problems.map((problem) => problem.message).join(" ") || "The workflow could not be read.");
        return;
      }
      const library = await workflowRepository.library();
      const base = library.versions.find((version) => version.id === selected.versionId);
      if (!base) throw new Error("The selected shared version is unavailable.");
      const patch = definitionPatch(JSON.parse(JSON.stringify(base.definition)), JSON.parse(JSON.stringify(inspection.definition)));
      const result = await workflowRepository.preview(projectId, selected.versionId, patch);
      setChoice(mode); setPreviewText(draft.text); setPreview(result);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!preview || !selected || !draft) return;
    if (draft.text !== previewText) { setPreview(null); setError("Preview again"); return; }
    setBusy(true); setError(null);
    try {
      let versionId = selected.versionId;
      let overrides = preview.proposed.overrides;
      if (choice === "shared") {
        versionId = crypto.randomUUID();
        const inspection = await workflowRepository.saveVersion(selected.workflowId, versionId, draft, crypto.randomUUID());
        if (!inspection.definition || inspection.problems.length) throw new Error(inspection.problems.map((problem) => problem.message).join(" "));
        overrides = [];
      }
      const result = await workflowRepository.selectProject(projectId, selected.effectiveVersionId, versionId, overrides, crypto.randomUUID(), crypto.randomUUID());
      if (result.status !== "done") throw new Error("The project change was not applied.");
      setSelected(await workflowRepository.loadProject(projectId, name));
      setPreview(null);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div data-testid="workflow-save-controls">
    <button disabled={!selected || busy} onClick={() => void prepare("local")}>Keep in this project</button>{" "}
    <button disabled={!selected || busy} onClick={() => void prepare("shared")}>Save as shared version</button>
    <FailLine error={error} />
    {preview && <div role="dialog" aria-label="Preview workflow changes" data-testid="workflow-preview">
      <h3>Changes</h3>
      <ul>{Object.entries(preview.proposed.effectiveDefinition.nodes).map(([id, node]) => {
        const previous = preview.current?.effectiveDefinition.nodes[id];
        if (!node || JSON.stringify(previous) === JSON.stringify(node)) return null;
        return <li key={id}>{previous ? `Changes ${previous.title}` : `Adds ${node.title}`}</li>;
      })}{Object.entries(preview.current?.effectiveDefinition.nodes ?? {}).map(([id, node]) => !preview.proposed.effectiveDefinition.nodes[id] && node ? <li key={id}>Removes {node.title}</li> : null)}</ul>
      <p>Pinned runs: {preview.pinnedRuns.length} · Affected tickets: {preview.affectedTickets.length}</p>
      <ul>{preview.pinnedRuns.map((run) => <li key={run.runId}>{run.ticketId ?? run.runId}: {run.state}</li>)}</ul>
      <button disabled={busy} onClick={() => void save()}>Confirm {choice === "local" ? "project change" : "shared version"}</button>{" "}
      <button disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
    </div>}
  </div>;
}

/** First attachment for an imported project. */
export function UseWorkflow({ projectId, onAttached }: { projectId: string; onAttached: () => void }) {
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [versionId, setVersionId] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; void workflowRepository.library().then((value) => { if (active) setLibrary(value); }, (reason: unknown) => { if (active) setError(reason); }); return () => { active = false; }; }, []);
  const attach = async () => {
    setBusy(true); setError(null);
    try {
      const result = await workflowRepository.selectProject(projectId, null, versionId, [], versionId, crypto.randomUUID());
      if (result.status !== "done") throw new Error("The workflow was not attached.");
      onAttached();
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div data-testid="use-workflow">
    <label>Workflow <select value={versionId} onChange={(event) => { setVersionId(event.target.value); }}>
      <option value="">Choose a workflow</option>
      {library && workflowVersions(library).map(({ version, label }) => <option key={version.id} value={version.id}>{label}</option>)}
    </select></label>{" "}
    <button type="button" disabled={!versionId || busy} onClick={() => void attach()}>Use workflow</button>
    <FailLine error={error} />
  </div>;
}


export function ProjectFolder({ projectId, initialPath, onSaved }: { projectId: string; initialPath: string | null; onSaved?: (path: string) => void }) {
  const [path, setPath] = useState(initialPath ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { setPath(initialPath ?? ""); }, [projectId, initialPath]);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const result = await nextApi.setProjectFolder(projectId, path.trim(), crypto.randomUUID());
      if (result.status !== "done") throw new Error("The project folder was not saved.");
      rememberFolder(path.trim());
      onSaved?.(path.trim());
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div data-testid="project-folder">
    <FolderInput value={path} onChange={setPath} />{" "}
    {nextApi.hasNativeFolderPicker() && <button type="button" onClick={() => void nextApi.chooseProjectFolder().then((chosen) => { if (chosen) setPath(chosen); })}>Choose folder</button>}{" "}
    <button type="button" disabled={busy || !path.trim() || path.trim() === initialPath} onClick={() => void save()}>Save folder</button>
    <FailLine error={error} />
  </div>;
}
