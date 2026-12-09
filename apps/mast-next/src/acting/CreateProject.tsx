import { useEffect, useState } from "react";
import { FolderInput, rememberFolder } from "./FolderInput";
import { nextApi } from "../api/engine";
import type { WorkflowLibrary } from "../api/generated/bridge/workflows";
import { FailLine } from "./act";
import { workflowVersions } from "../concepts/next/wf/versions";

export function CreateProject({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [versionId, setVersionId] = useState("");
  const [library, setLibrary] = useState<WorkflowLibrary | null>(null);
  const [error, setError] = useState<unknown>("");
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const [projectId] = useState(() => crypto.randomUUID());
  const native = !!(window as Window & { __TAURI__?: unknown }).__TAURI__;
  useEffect(() => { void nextApi.workflowLibrary().then((value) => { const versions = workflowVersions(value); setLibrary(value); setVersionId((versions.find((entry) => entry.latest && entry.version.workflowId === "cofactr-project") ?? versions[0])?.version.id ?? ""); }, (reason: unknown) => setError(String(reason))); }, []);
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const result = await nextApi.createProject({ projectId, name, executionRoot: folder, workflowVersionId: versionId || null, operationId: requestId });
      if (result.status !== "done") throw new Error("Project creation was not completed.");
      rememberFolder(folder);
      onCreated(result.projectId);
    } catch (reason) { setError(reason); } finally { setBusy(false); }
  };
  return <div className="nw-back" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="nw" role="dialog" aria-label="New project">
      <header><b>New project</b><span className="grow"/><button aria-label="Close" onClick={onClose}>×</button></header>
      <label>Name <input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label>
      <FolderInput value={folder} onChange={setFolder} />
      {native && <button type="button" onClick={() => void nextApi.chooseProjectFolder().then((path) => { if (path) setFolder(path); }, (reason: unknown) => setError(String(reason)))}>Choose folder</button>}
      <label>Use workflow <select value={versionId} onChange={(event) => setVersionId(event.target.value)}><option value="">Choose later</option>{library && workflowVersions(library).map(({ version, label }) => <option key={version.id} value={version.id}>{label}</option>)}</select></label>
      <FailLine error={error} />
      <button disabled={busy || !name.trim() || !folder.trim()} onClick={() => void submit()}>Create project</button>
    </div>
  </div>;
}
