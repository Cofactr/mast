import { useEffect, useMemo, useState } from "react";
import type { WorkflowInspection } from "../../../api/generated/bridge/workflows";
import type { WfFile, Kind, Problem } from "./schema";
import { KINDS, outcomesOf } from "./schema";
import { LaneGraph } from "./LaneGraph";
import { useWf, wf, workflowRepository } from "./store";
import "./graphEditor.css";

/** An isolated draft: nothing in the active project changes until a version is selected. */
export function GraphEditor({ file, workflowId, projectId, onClose }: {
  file: WfFile; workflowId: string; projectId?: string; onClose: () => void;
}) {
  const [name] = useState(() => `graph-draft:${crypto.randomUUID()}`);
  const [source] = useState(() => structuredClone(file));
  const [initial] = useState(() => JSON.stringify(file));
  const [inspection, setInspection] = useState<{ text: string; result: WorkflowInspection }>();
  const [kind, setKind] = useState<Kind>("agent");
  const [confirmation, setConfirmation] = useState<"delete" | "cancel" | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = useWf();
  const doc = state.docs[name];
  useEffect(() => {
    wf.put(name, source);
    wf.select(null);
    return () => wf.close(name);
  }, [name, source]);
  useEffect(() => {
    if (!doc) return;
    let active = true;
    void workflowRepository.inspect(doc.text).then((result) => {
      if (active) setInspection({ text: doc.text, result });
    }, (reason: unknown) => { if (active) { setInspection(undefined); setError(String(reason)); } });
    return () => { active = false; };
  }, [doc?.text]);
  const problems = useMemo<Problem[]>(() => (inspection?.text === doc?.text ? inspection.result.problems : []).map((problem, index) => ({
    id: `${problem.code}:${problem.node ?? ""}:${index}`, sev: "error", node: problem.node ?? undefined, msg: problem.message,
  })), [inspection, doc?.text]);
  if (!doc) return <div>Loading workflow…</div>;
  const fileDraft = doc.good;
  const selected = state.sel?.t === "node" ? state.sel.id : null;
  const node = selected ? fileDraft.nodes[selected] : undefined;
  const dirty = JSON.stringify(fileDraft) !== initial;
  const valid = inspection?.text === doc.text && !!inspection.result.definition && inspection.result.problems.length === 0;
  const cancel = () => {
    if (dirty && !saved && confirmation !== "cancel") { setConfirmation("cancel"); return; }
    onClose();
  };
  const remove = () => {
    if (!selected) return;
    if (confirmation !== "delete") { setConfirmation("delete"); return; }
    wf.removeNode(name, selected); setConfirmation(null);
  };
  const save = async () => {
    if (!valid || busy) return;
    setBusy(true); setError("");
    try {
      const result = await workflowRepository.saveVersion(workflowId, crypto.randomUUID(), doc, crypto.randomUUID());
      if (!result.definition || result.problems.length) { setInspection({ text: doc.text, result }); return; }
      window.dispatchEvent(new Event("mast-workflow-library-changed"));
      setSaved(true);
    } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  return <div className="graph-editor" data-testid="graph-editor" tabIndex={-1} onKeyDown={(event) => {
    const target = event.target as HTMLElement;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); return; }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) wf.redo(name); else wf.undo(name); return; }
    if (event.key === "Escape") { event.preventDefault(); cancel(); return; }
    if (target.matches("input, textarea, select") || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.toLowerCase() === "n") { event.preventDefault(); wf.addNode(name, kind); }
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(); }
  }}>
    <div className="graph-editor-bar">
      <label>Step kind <select aria-label="Step kind" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>{KINDS.map((item) => <option key={item}>{item}</option>)}</select></label>
      <button data-testid="graph-add" onClick={() => wf.addNode(name, kind)}>Add step</button>
      <button disabled={!doc.history.length} onClick={() => wf.undo(name)}>Undo</button>
      <button disabled={!doc.future?.length} onClick={() => wf.redo(name)}>Redo</button>
      <button disabled={!valid || busy || !dirty} data-testid="graph-save" onClick={() => void save()}>Save</button>
      <button onClick={cancel}>{confirmation === "cancel" ? "Discard changes" : "Cancel"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {saved && <div role="dialog" aria-label="Use workflow version"><p>Use this version for this project?</p>{projectId && <button onClick={() => { onClose(); window.dispatchEvent(new CustomEvent("mast-workflow-upgrade-requested", { detail: projectId })); }}>Use latest version</button>}<button onClick={onClose}>{projectId ? "Later" : "Done"}</button></div>}
    <div className="graph-editor-content">
      <div className="graph-editor-canvas"><LaneGraph name={name} f={fileDraft} problems={problems} edit /></div>
      <aside className="graph-editor-panel">
        <label>Step <select aria-label="Selected step" value={selected ?? ""} onChange={(event) => { wf.select(event.target.value ? { t: "node", id: event.target.value } : null); setConfirmation(null); }}><option value="">Select a step</option>{Object.entries(fileDraft.nodes).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>
        {node && selected && <>
          <label>Title <input aria-label="Step title" value={node.title} onChange={(event) => wf.patchNode(name, selected, { title: event.target.value })} /></label>
          <button data-testid="graph-delete" onClick={remove}>{confirmation === "delete" ? "Press again to delete step" : "Delete step"}</button>
          {outcomesOf(node).map((outcome) => <label key={outcome}>{outcome} <select aria-label={`Target of ${outcome}`} value={fileDraft.edges.find((edge) => edge.from === selected && edge.on === outcome)?.to ?? ""} onChange={(event) => {
            const edge = fileDraft.edges.find((item) => item.from === selected && item.on === outcome);
            if (event.target.value) wf.connect(name, selected, outcome, event.target.value, edge?.loop); else wf.disconnect(name, selected, outcome);
          }}><option value="">No connection</option>{Object.entries(fileDraft.nodes).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>)}
        </>}
        {problems.length > 0 && <ul data-testid="graph-problems">{problems.map((problem) => <li key={problem.id}><button onClick={() => problem.node && wf.select({ t: "node", id: problem.node })}>{problem.msg}</button></li>)}</ul>}
      </aside>
    </div>
  </div>;
}
