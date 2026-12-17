import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkflowInspection } from "../../../api/generated/bridge/workflows";
import type { WfFile, Kind, Problem } from "./schema";
import { KINDS, STEP_HELP, outcomeHelp, outcomesOf } from "./schema";
import { LaneGraph } from "./LaneGraph";
import { getWf, useWf, wf, workflowRepository } from "./store";
import { tabs } from "../tabs";
import "./graphEditor.css";

/** An isolated draft: nothing in the active project changes until a version is selected. */
export function GraphEditor({ file, workflowId, projectId, displayName, tabId, onClose }: {
  file: WfFile; workflowId: string; projectId?: string; displayName: string; tabId: string; onClose: () => void;
}) {
  const [name] = useState(() => `graph-draft:${crypto.randomUUID()}`);
  const [source] = useState(() => structuredClone(file));
  const [initial] = useState(() => JSON.stringify(file));
  const [inspection, setInspection] = useState<{ text: string; result: WorkflowInspection }>();
  const [kind, setKind] = useState<Kind>("agent");
  const [confirmation, setConfirmation] = useState<"delete" | "cancel" | null>(null);
  const [saved, setSaved] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const state = useWf();
  const doc = state.docs[name];
  useEffect(() => {
    tabs.setTitle(tabId, `Editing workflow · ${displayName}`);
    return () => tabs.setTitle(tabId);
  }, [tabId, displayName]);
  useEffect(() => {
    wf.put(name, source);
    wf.select(null);
    return () => wf.close(name);
  }, [name, source]);
  useEffect(() => { if (doc) root.current?.focus(); }, [!!doc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setConfirmation(null); }, [state.sel?.id]);
  useEffect(() => {
    if (!doc) return;
    let active = true;
    void workflowRepository.inspect(doc.text).then((result) => {
      if (active) setInspection({ text: doc.text, result });
    }, (reason: unknown) => { if (active) { setInspection(undefined); setError(String(reason)); } });
    return () => { active = false; };
  }, [doc?.text]);
  const problems = useMemo<Problem[]>(() => (inspection && doc && inspection.text === doc.text ? inspection.result.problems : []).map((problem, index) => ({
    id: `${problem.code}:${problem.node ?? ""}:${index}`, sev: "error", node: problem.node ?? undefined, msg: problem.message,
  })), [inspection, doc?.text]);
  if (!doc) return <div>Loading workflow…</div>;
  const fileDraft = doc.good;
  const selected = state.sel?.t === "node" ? state.sel.id : null;
  const node = selected ? fileDraft.nodes[selected] : undefined;
  const dirty = JSON.stringify(fileDraft) !== initial;
  const valid = inspection?.text === doc.text && !!inspection.result.definition && inspection.result.problems.length === 0;
  const cancel = () => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.classList.contains("lc-inline-title")) active.blur();
    const current = getWf().docs[name];
    if (current && JSON.stringify(current.good) !== initial && !saved && confirmation !== "cancel") { setConfirmation("cancel"); return; }
    onClose();
  };
  const remove = () => {
    if (!selected) return;
    if (confirmation !== "delete") { setConfirmation("delete"); return; }
    wf.removeNode(name, selected); setConfirmation(null);
  };
  const save = async () => {
    if (!valid || busy) return;
    const current = getWf().docs[name];
    if (!current || JSON.stringify(current.good) === initial) return;
    setBusy(true); setError("");
    try {
      const versionId = crypto.randomUUID();
      const result = await workflowRepository.saveVersion(workflowId, versionId, { ...current, layout: {} }, crypto.randomUUID());
      if (!result.definition || result.problems.length) { setInspection({ text: current.text, result }); return; }
      window.dispatchEvent(new Event("mast-workflow-library-changed"));
      setSaved(versionId);
    } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  return <div ref={root} className="graph-editor" data-testid="graph-editor" tabIndex={-1} onKeyDown={(event) => {
    if (busy || saved) return;
    const target = event.target as HTMLElement;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); if (target.classList.contains("lc-inline-title")) target.blur(); void save(); return; }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); if (target.classList.contains("lc-inline-title")) target.blur(); if (event.shiftKey) wf.redo(name); else wf.undo(name); return; }
    if (event.key === "Escape") { event.preventDefault(); cancel(); return; }
    if (target.matches("input, textarea, select") || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.toLowerCase() === "n") { event.preventDefault(); wf.addNode(name, kind); }
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(); }
  }}>
    <h3 className="graph-editor-title">Editing workflow · {displayName}</h3>
    <div className="graph-editor-bar" inert={busy || !!saved}>
      <details className="graph-add-menu"><summary className="we-b" data-testid="graph-add">Add step</summary><div className="mn-tabmenu" role="menu" aria-label="Step kind">{KINDS.map((item) => <button role="menuitem" title={[STEP_HELP[item].description, ...Object.entries(STEP_HELP[item].outcomes).map(([outcome, text]) => `${outcome}: ${text}`)].join(" ")} key={item} onClick={(event) => { setKind(item); wf.addNode(name, item); (event.currentTarget.closest("details") as HTMLDetailsElement).open = false; }}>{item === "fanout" ? "For each ticket" : item}</button>)}</div></details>
      <button className="we-b" disabled={!doc.history.length} onClick={() => wf.undo(name)}>Undo</button>
      <button className="we-b" disabled={!doc.future?.length} onClick={() => wf.redo(name)}>Redo</button>
      <button className="we-b p" disabled={!valid || busy || !dirty} data-testid="graph-save" onClick={() => void save()}>Save</button>
      {problems.length > 0 && <span className="graph-problem-count" role="status">{problems.length} {problems.length === 1 ? "problem" : "problems"}</span>}
      <button className="we-b" onClick={cancel}>{confirmation === "cancel" ? "Discard changes" : "Cancel"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {saved && <div role="dialog" aria-label="Use workflow version"><p>{projectId ? "Use this version for this project?" : "Workflow version saved."}</p>{projectId && <button onClick={() => { onClose(); window.dispatchEvent(new CustomEvent("mast-workflow-upgrade-requested", { detail: { projectId, versionId: saved } })); }}>Use this version</button>}<button onClick={onClose}>{projectId ? "Later" : "Done"}</button></div>}
    <div className="graph-editor-content" inert={busy || !!saved}>
      <div className="graph-editor-canvas"><LaneGraph name={name} f={fileDraft} problems={problems} edit realProject={!!projectId} /></div>
      <aside className="graph-editor-panel">
        <label>First step <select aria-label="First step" value={fileDraft.start} onChange={(event) => wf.setStart(name, event.target.value)}>{Object.entries(fileDraft.nodes).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>
        <label>Step <select aria-label="Selected step" value={selected ?? ""} onChange={(event) => { wf.select(event.target.value ? { t: "node", id: event.target.value } : null); setConfirmation(null); }}><option value="">Select a step</option>{Object.entries(fileDraft.nodes).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>
        {node && selected && <>
          <div className="step-help mut" data-testid="step-help"><div>{STEP_HELP[node.kind].description}</div>{outcomesOf(node).map((outcome) => <div key={outcome}><b>{outcome}:</b> {outcomeHelp(node.kind, outcome)}</div>)}</div>
          <label>Title <input aria-label="Step title" value={node.title} onChange={(event) => wf.patchNode(name, selected, { title: event.target.value })} /></label>
          {node.kind === "agent" && <label>Instructions <textarea aria-label="Instructions" value={node.prompt ?? ""} onChange={(event) => wf.patchNode(name, selected, { prompt: event.target.value })} /></label>}
          {node.kind === "gate" && <><label>Gate type <select aria-label="Gate type" value={node.tp ?? ""} onChange={(event) => { const type = event.target.value; wf.patchNode(name, selected, { tp: type, ask: { ...(node.ask ?? { text: "" }), kind: type } }); if (type === "approve") wf.setOutcomes(name, selected, ["approved", "rejected"]); else if (type === "choose") wf.setOutcomes(name, selected, ["choice_1", "choice_2"]); }}>{["approve", "choose", "ask", "review", "handoff", "answer"].map((value) => <option key={value}>{value}</option>)}</select></label><label>Question <textarea aria-label="Question" value={node.ask?.text ?? ""} onChange={(event) => wf.patchNode(name, selected, { ask: { ...(node.ask ?? { kind: "approve" }), text: event.target.value } })} /></label></>}
          {node.kind === "gate" && node.tp === "choose" && <label>Choices <input aria-label="Choices (comma separated)" key={`${selected}:${outcomesOf(node).join("|")}`} defaultValue={outcomesOf(node).join(", ")} onBlur={(event) => { const choices = [...new Set(event.target.value.split(",").map((value) => value.trim().replace(/\s+/g, "_")).filter(Boolean))]; if (choices.length) wf.setOutcomes(name, selected, choices); }} /></label>}
          {node.kind === "fanout" && <label>Concurrency <input type="number" min={1} max={10} aria-label="Concurrency" value={node.concurrency ?? 1} onChange={(event) => wf.patchNode(name, selected, { concurrency: Math.max(1, Math.min(10, Number(event.target.value) || 1)) })} /></label>}
          {node.kind === "fanout" && <label>First repeated step <select aria-label="First repeated step" value={node.body?.entry ?? ""} onChange={(event) => wf.patchNode(name, selected, { body: event.target.value ? { ...node.body, entry: event.target.value } : undefined })}><option value="">Select a step</option>{Object.entries(fileDraft.nodes).filter(([id]) => id !== selected).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>}
          {outcomesOf(node).map((outcome) => <div key={outcome}><label>{outcome} <select aria-label={`Target of ${outcome}`} value={fileDraft.edges.find((edge) => edge.from === selected && edge.on === outcome)?.to ?? ""} onChange={(event) => {
            const edge = fileDraft.edges.find((item) => item.from === selected && item.on === outcome);
            if (event.target.value) wf.connect(name, selected, outcome, event.target.value, edge?.loop); else wf.disconnect(name, selected, outcome);
          }}><option value="">No connection</option>{Object.entries(fileDraft.nodes).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>{fileDraft.edges.some((edge) => edge.from === selected && edge.on === outcome) && <label className="graph-loop"><input type="checkbox" aria-label={`Loop for ${outcome}`} checked={!!fileDraft.edges.find((edge) => edge.from === selected && edge.on === outcome)?.loop} onChange={(event) => wf.setLoop(name, selected, outcome, event.target.checked ? { open: true } : null)} /> Loop</label>}{problems.filter((problem) => problem.node === selected && problem.msg.includes(`‘${outcome}’`)).map((problem) => <span className="graph-edge-error" key={problem.id}>{problem.msg}</span>)}</div>)}
        </>}
        {problems.length > 0 && <ul data-testid="graph-problems">{problems.map((problem) => <li key={problem.id}><button onClick={() => problem.node && wf.select({ t: "node", id: problem.node })}>{problem.msg}</button></li>)}</ul>}
        {node && selected && <button className="btn sm danger graph-delete" data-testid="graph-delete" onClick={remove}>{confirmation === "delete" ? "Press again to delete step" : "Delete step"}</button>}
      </aside>
    </div>
  </div>;
}
