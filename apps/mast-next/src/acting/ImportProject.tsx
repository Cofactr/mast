import { useState } from "react";
import type { ImportPlan } from "../api/generated/ImportPlan";
import { useEscapeLayer } from "../escape";
import { nextApi } from "../api/engine";

export interface ImportCandidate {
  id: string;
  kind: "space" | "workItem";
  name: string;
  openCount: number;
  completedCount: number;
}
export interface ImportPreview {
  plan: ImportPlan;
  dropped: string[];
}
export interface ImportProjectApi {
  list(backup: string): Promise<ImportCandidate[]>;
  preview(backup: string, project: ImportCandidate): Promise<ImportPreview>;
  apply(plan: ImportPlan, operationId: string): Promise<void>;
  undo(projectId: string, operationId: string): Promise<{ status: string }>;
}

export const importProjectApi: ImportProjectApi = {
  list: nextApi.importList,
  preview: (backup, project) => nextApi.importPreview(backup, project.kind, project.id),
  apply: nextApi.importApply,
  undo: nextApi.importUndo,
};

export function ImportProject({ api, readOnly, onClose }: { api: ImportProjectApi; readOnly: boolean; onClose(): void }) {
  const [backup, setBackup] = useState("");
  const [projects, setProjects] = useState<ImportCandidate[]>([]);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const [undoOperationId, setUndoOperationId] = useState(() => crypto.randomUUID());
  const [confirmUndo, setConfirmUndo] = useState(false);
  useEscapeLayer(onClose);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  const project = projects.find((candidate) => `${candidate.kind}:${candidate.id}` === selected);
  return <div className="mn-dialog-back" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="mn-dialog" role="dialog" aria-modal="true" aria-label="Import a project" data-testid="import-project">
      <h3>Import a project</h3>
      <button disabled={busy} onClick={() => void run(async () => { setBackup(""); setProjects(await api.list("")); setSelected(""); setPreview(null); })}>Read from Mast</button>
      <details><summary>Use a backup</summary><label>Path to Mast backup<input disabled={busy} value={backup} onChange={(event) => { setBackup(event.target.value); setProjects([]); setPreview(null); }} /></label>
      <button disabled={busy || !backup.trim()} onClick={() => void run(async () => { setProjects(await api.list(backup)); setSelected(""); setPreview(null); })}>Find projects</button></details>
      {projects.length > 0 && <label>Project<select disabled={busy} value={selected} onChange={(event) => { setSelected(event.target.value); setPreview(null); setResult(""); }}>
        <option value="">Choose a project</option>{projects.map((candidate) => <option key={`${candidate.kind}:${candidate.id}`} value={`${candidate.kind}:${candidate.id}`}>{candidate.name} ({candidate.openCount} open, {candidate.completedCount} done)</option>)}
      </select></label>}
      {project && !preview && <button disabled={busy} onClick={() => void run(async () => { setPreview(await api.preview(backup, project)); setOperationId(crypto.randomUUID()); setUndoOperationId(crypto.randomUUID()); })}>Preview</button>}
      {preview && <><h4>Preview: {preview.plan.project.name}</h4><table><thead><tr><th>Work item → ticket</th><th>Status</th><th>Depends on</th><th>Links</th></tr></thead><tbody>
        {preview.plan.tickets.map((ticket) => <tr key={ticket.id}><td>{ticket.title}</td><td>{ticket.status}</td><td>{preview.plan.dependencies.filter((dependency) => dependency.ticketId === ticket.id).map((dependency) => preview.plan.tickets.find((candidate) => candidate.id === dependency.dependsOnTicketId)?.title ?? "Unavailable").join(", ") || "—"}</td><td>{[ticket.linear && "Linear", ticket.pullRequest && "Pull request"].filter(Boolean).join(", ") || "—"}</td></tr>)}
      </tbody></table><h4>Dropped or ambiguous</h4><ul>{preview.dropped.map((item, index) => <li key={index}>{item}</li>)}</ul>
      {readOnly && <p>Turn off read-only to import.</p>}
      {!result && <button disabled={busy || readOnly} onClick={() => void run(async () => { await api.apply(preview.plan, operationId); setResult("Project imported."); })}>Import</button>}
      {result && <><p role="status">{result}</p>{result === "Project imported." && <button disabled={busy || readOnly} onClick={() => void run(async () => { const response = await api.undo(preview.plan.project.id, undoOperationId); if (response.status === "confirmationRequired") { setConfirmUndo(true); return; } setResult("Import undone."); })}>{confirmUndo ? "Confirm undo" : "Undo import"}</button>}</>}
      </>}
      {error && <p role="alert">{error}</p>}
      <button onClick={onClose}>Close</button>
    </div>
  </div>;
}
