import type { ActionFailure, Vitals } from "./contract";
import { watchTranscript } from "./transcripts";

interface TauriApi {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
}
const tauri = () => (window as Window & { __TAURI__?: TauriApi }).__TAURI__;
const base = "http://127.0.0.1:5181";
export class ActionError extends Error implements ActionFailure {
  readonly code: ActionFailure["code"];
  constructor(code: ActionFailure["code"], message: string) { super(message); this.name = "ActionError"; this.code = code; }
}
function actionError(value: unknown, fallback: string): ActionError {
  const error = value as { code?: unknown; message?: unknown; error?: unknown } | null;
  const code = "failed";
  const message = typeof error?.message === "string" ? error.message : typeof error?.error === "string" ? error.error : typeof value === "string" ? value : fallback;
  return new ActionError(code, message);
}
// The independent Mast Next store contract is generated from next-core.
const nextBase = import.meta.env?.VITE_MAST_NEXT_BRIDGE || base;
async function nextGet<T>(path: string): Promise<T> {
  const response = await fetch(nextBase + path);
  if (!response.ok) throw new Error(`Bridge request failed: ${response.status}`);
  return response.json() as Promise<T>;
}
export type { NextCommand } from "./generated/bridge/commands";
import type { NextCommand } from "./generated/bridge/commands";
export type NextCommandResult = { status: "done" | "confirmationRequired" };
function watchNext<T>(projectId: string | null, callback: (snapshot: T) => void): () => void {
  const native = tauri();
  let stopped = false;
  if (!native) {
    const path = projectId === null ? "/next/global/events" : `/next/projects/${encodeURIComponent(projectId)}/events`;
    const source = new EventSource(nextBase + path);
    source.onopen = () => {
      if (projectId === null && !performance.getEntriesByName("startup-stream-open").length) performance.mark("startup-stream-open");
    };
    source.onmessage = event => { if (!stopped) callback(JSON.parse(event.data) as T); };
    return () => { stopped = true; source.close(); };
  }
  type Payload = { watchId: number; snapshot: T };
  let watchId: number | undefined;
  let unlisten: (() => void) | undefined;
  const pending: Payload[] = [];
  const receive = (payload: Payload) => { if (watchId === undefined) { pending.push(payload); return; } if (!stopped && payload.watchId === watchId) callback(payload.snapshot); };
  void native.event.listen<Payload>("mast-next-snapshot", event => receive(event.payload)).then(async stop => {
    if (stopped) { stop(); return; }
    unlisten = stop;
    watchId = await native.core.invoke<number>("next_watch", { projectId });
    if (stopped) { stop(); await native.core.invoke("next_stop_watch", { watchId }); return; }
    pending.forEach(receive);
  }).catch(() => { unlisten?.(); });
  return () => { stopped = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke("next_stop_watch", { watchId }); };
}
async function importRequest<T>(command: string, path: string, input: Record<string, unknown>): Promise<T> {
  const native = tauri();
  if (native) return native.core.invoke<T>(command, input);
  const response = await fetch(nextBase + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const value = await response.json();
  if (!response.ok) throw actionError(value, "Import request failed");
  return value as T;
}
export type FolderSuggestion = { path: string; name: string; displayPath: string; git: boolean };
export type FolderResults = { suggestions: FolderSuggestion[]; exists: boolean | null };
export type PostReview = { projectId: string; reviewId: string; event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES"; body: string; operationId: string };
export const nextApi = {
  ticketDiff: (projectId: string, askId: string): Promise<{ files: import("./generated/DiffFile").DiffFile[]; truncated: boolean }> =>
    tauri()?.core.invoke("next_ticket_diff", { projectId, askId }) ?? nextGet(`/next/projects/${encodeURIComponent(projectId)}/asks/${encodeURIComponent(askId)}/diff`),
  recovery: (): Promise<import("./generated/RecoverySnapshot").RecoverySnapshot> => tauri()?.core.invoke("next_recovery") ?? nextGet("/next/recovery"),
  async readAttachment(chatId: string, path: string, offset: number): Promise<{ name: string; mimeType: string; data: string; nextOffset: number; done: boolean }> {
    const input = { chatId, path, offset };
    const native = tauri();
    if (native) return native.core.invoke("next_read_attachment", { input });
    const response = await fetch(nextBase + "/next/attachments/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    if (!response.ok) throw new Error("Image unavailable");
    return response.json();
  },
  async postReview(command: PostReview): Promise<NextCommandResult> {
    const native = tauri();
    if (!native) throw new Error("Posting a review is available only in the Mast Next app.");
    try { return await native.core.invoke("next_post_review", { command }); }
    catch (error) { throw actionError(error, "Review posting failed"); }
  },
  async searchFolders(query: string, recent: string[]): Promise<FolderResults> {
    const native = tauri();
    if (native) return native.core.invoke("next_search_folders", { input: { query, recent } });
    const response = await fetch(nextBase + "/next/folders/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, recent }) });
    if (!response.ok) throw new Error("Folder search unavailable");
    return response.json() as Promise<FolderResults>;
  },
  async createProject(request: import("./generated/bridge/CreateProject").CreateProject): Promise<NextCommandResult & { projectId: string }> {
    const native = tauri();
    if (native) { try { return await native.core.invoke("next_create_project", { request }); } catch (error) { throw actionError(error, "Project creation failed"); } }
    const response = await fetch(nextBase + "/next/projects/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
    const value = await response.json();
    if (!response.ok) throw actionError(value, "Project creation failed");
    return value;
  },
  async setProjectFolder(projectId: string, path: string, operationId: string): Promise<NextCommandResult> {
    const native = tauri();
    if (native) { try { return await native.core.invoke("next_set_project_folder", { projectId, path, operationId }); } catch (error) { throw actionError(error, "Could not set project folder"); } }
    const response = await fetch(nextBase + "/next/workflows/folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, path, operationId }) });
    const value = await response.json(); if (!response.ok) throw actionError(value, "Could not set project folder"); return value;
  },
  hasNativeFolderPicker: () => !!tauri(),
  chooseProjectFolder: (): Promise<string | null> => tauri()?.core.invoke("next_choose_project_folder") ?? Promise.resolve(null),
  workflowLibrary: (): Promise<import("./generated/bridge/workflows").WorkflowLibrary> => tauri()?.core.invoke("next_workflow_library") ?? nextGet("/next/workflows"),
  projectWorkflow: (projectId: string): Promise<import("./generated/bridge/workflows").ProjectWorkflow | null> => tauri()?.core.invoke("next_project_workflow", { projectId }) ?? nextGet(`/next/projects/${encodeURIComponent(projectId)}/workflow`),
  async inspectWorkflow(text: string): Promise<import("./generated/bridge/workflows").WorkflowInspection> {
    const native = tauri();
    if (native) return native.core.invoke("next_inspect_workflow", { text });
    const response = await fetch(nextBase + "/next/workflows/inspect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    if (!response.ok) throw new Error(`Workflow inspection failed: ${response.status}`);
    return response.json();
  },
  async previewWorkflow(projectId: string, versionId: string, overrides: import("./generated/bridge/workflows").PatchOperation[]): Promise<import("./generated/bridge/workflows").WorkflowUpgradePreview> {
    const native = tauri();
    if (native) return native.core.invoke("next_preview_workflow", { projectId, versionId, overrides });
    const response = await fetch(nextBase + "/next/workflows/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, versionId, overrides }) });
    const value = await response.json(); if (!response.ok) throw actionError(value, "Workflow preview failed"); return value;
  },
  async workflowAction(command: import("./generated/bridge/workflows").WorkflowCommand): Promise<NextCommandResult> {
    const native = tauri();
    let result: NextCommandResult;
    if (native) { try { result = await native.core.invoke("next_workflow_action", { command }); } catch (error) { throw actionError(error, "Workflow command failed"); } }
    else {
      const response = await fetch(nextBase + "/next/workflows/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
      const value = await response.json(); if (!response.ok) throw actionError(value, "Workflow command failed"); result = value;
    }
    if (result.status === "done" && command.type === "setProject") window.dispatchEvent(new CustomEvent("mast-next-workflow-changed", { detail: command.projectId }));
    return result;
  },
  importList: (backup: string) => importRequest<import("../acting/ImportProject").ImportCandidate[]>("next_import_list", "/next/import/list", { backup }),
  importPreview: (backup: string, kind: "space" | "workItem", id: string) => importRequest<import("../acting/ImportProject").ImportPreview>("next_import_preview", "/next/import/preview", { backup, kind, id }),
  importApply: (plan: import("./generated/ImportPlan").ImportPlan, operationId: string) => importRequest<void>("next_import_apply", "/next/import/apply", { plan, operationId }),
  importUndo: (projectId: string, operationId: string) => importRequest<{ status: string }>("next_import_undo", "/next/import/undo", { projectId, operationId }),
  watchWorkspaceSearch(request: import("./generated/bridge/commands").SearchRequest, callback: (event: import("./contract-search").WorkspaceSearchEvent) => void, onError: (message: string) => void): () => void {
    const native=tauri();let stopped=false;let watchId:number|undefined;let unlisten:(()=>void)|undefined;
    if (!native) {const source=new EventSource(`${nextBase}/next/search/events?request=${encodeURIComponent(JSON.stringify(request))}`);source.onmessage=event=>{if(!stopped) callback(JSON.parse(event.data));};source.addEventListener("complete",()=>source.close());source.onerror=()=>{if(!stopped) onError("Search stream interrupted.");source.close();};return ()=>{stopped=true;source.close();};}
    type Payload={watchId:number;frame:import("./contract-search").WorkspaceSearchEvent};const pending:Payload[]=[];
    const receive=(value:Payload)=>{if(watchId===undefined){pending.push(value);return;}if(!stopped && value.watchId===watchId)callback(value.frame);};
    void native.event.listen<Payload>("mast-next-search",event=>receive(event.payload)).then(async stop=>{if(stopped){stop();return;}unlisten=stop;watchId=await native.core.invoke<number>("next_watch_workspace_search",{request});if(stopped){stop();await native.core.invoke("next_stop_workspace_search",{watchId});return;}pending.forEach(receive);}).catch((error:unknown)=>{unlisten?.();if(!stopped)onError(String(error));});
    return ()=>{stopped=true;unlisten?.();if(watchId!==undefined)void native.core.invoke("next_stop_workspace_search",{watchId});};
  },
  watchTranscript: (chatId: string, callback: (frame: import("./generated/bridge/transcripts").TranscriptFrame) => void, onError: (message: string) => void): (() => void) => watchTranscript(tauri(), nextBase, chatId, callback, onError),
  async itemAction(command: import("./generated/bridge/items").ItemCommand): Promise<NextCommandResult> {
    const native = tauri();
    if (native) { try { return await native.core.invoke<NextCommandResult>("next_item_action", { command }); } catch (error) { throw actionError(error, "Command failed"); } }
    const response = await fetch(nextBase + "/next/items/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
    const value = await response.json(); if (!response.ok) throw actionError(value, "Command failed"); return value as NextCommandResult;
  },
  editQueue: (input: import("./generated/bridge/commands").QueueEdit): Promise<import("./generated/bridge/commands").QueueEditResult | {status: "confirmationRequired"}> => nextApi.command({type:"queueEdit",input}) as Promise<import("./generated/bridge/commands").QueueEditResult | {status: "confirmationRequired"}>,
  mutateQueue: (input: import("./generated/bridge/commands").QueueMutation): Promise<NextCommandResult & {applied?: boolean}> => nextApi.command({type:"queueMutation",input}),
  watchQueue(chatId: string, callback: (snapshot: import("./generated/bridge/commands").QueueSnapshot) => void, onError: (message: string) => void): () => void {
    const native=tauri();let stopped=false;let watchId:number|undefined;let unlisten:(()=>void)|undefined;
    if (!native) {const source=new EventSource(`${nextBase}/next/chats/${encodeURIComponent(chatId)}/queue/events`);source.onmessage=event=>{if(!stopped) callback(JSON.parse(event.data));};source.onerror=()=>{if(!stopped) onError("Queue stream interrupted.");};return ()=>{stopped=true;source.close();};}
    type Payload={watchId:number;snapshot:import("./generated/bridge/commands").QueueSnapshot};const pending:Payload[]=[];
    const receive=(value:Payload)=>{if(watchId===undefined){pending.push(value);return;}if(!stopped && value.watchId===watchId)callback(value.snapshot);};
    void native.event.listen<Payload>("mast-next-queue",event=>receive(event.payload)).then(async stop=>{if(stopped){stop();return;}unlisten=stop;watchId=await native.core.invoke<number>("next_watch_queue",{chatId});if(stopped){stop();await native.core.invoke("next_stop_watch",{watchId});return;}pending.forEach(receive);}).catch((error:unknown)=>{unlisten?.();if(!stopped)onError(String(error));});
    return ()=>{stopped=true;unlisten?.();if(watchId!==undefined)void native.core.invoke("next_stop_watch",{watchId});};
  },
  interruptedRuns: (): Promise<import("./generated/bridge/commands").InterruptedRun[]> => tauri()?.core.invoke("next_interrupted_runs") ?? nextGet("/next/interrupted-runs"),
  retryErroredTurn: (input: import("./generated/bridge/commands").RetryErroredTurn): Promise<NextCommandResult> => nextApi.command({type:"retryErroredTurn",input}),
  resumeInterruptedRun: (input: import("./generated/bridge/commands").InterruptedRunAction): Promise<NextCommandResult> => nextApi.command({type:"resumeInterruptedRun",input}),
  dismissInterruptedRun: (input: import("./generated/bridge/commands").InterruptedRunAction): Promise<NextCommandResult> => nextApi.command({type:"dismissInterruptedRun",input}),
  respondToInput: (input: import("./generated/bridge/commands").RespondToInput): Promise<NextCommandResult> => nextApi.command({ type: "respondToInput", input }),
  listHarnesses: (): Promise<import("./generated/bridge/commands").HarnessCatalogEntry[]> => tauri()?.core.invoke("next_list_harnesses") ?? nextGet("/next/harnesses"),
  listModels: (harness: string): Promise<import("./generated/bridge/commands").ModelCatalogEntry[]> => tauri()?.core.invoke("next_list_models", { harness }) ?? nextGet(`/next/harnesses/${encodeURIComponent(harness)}/models`),
  getGlobal: async (): Promise<import("./generated/GlobalSnapshot").GlobalSnapshot> => {
    const startup = !performance.getEntriesByName("startup-global-sent").length;
    if (startup) performance.mark("startup-global-sent");
    const snapshot = await (tauri()?.core.invoke<import("./generated/GlobalSnapshot").GlobalSnapshot>("next_global") ?? nextGet<import("./generated/GlobalSnapshot").GlobalSnapshot>("/next/global"));
    if (startup) performance.mark("startup-global-received");
    return snapshot;
  },
  getProject: (projectId: string): Promise<import("./generated/ProjectSnapshot").ProjectSnapshot> => tauri()?.core.invoke("next_project", { projectId }) ?? nextGet(`/next/projects/${encodeURIComponent(projectId)}`),
  watchGlobal: (callback: (snapshot: import("./generated/GlobalSnapshot").GlobalSnapshot) => void): (() => void) => watchNext(null, callback),
  watchProject: (projectId: string, callback: (snapshot: import("./generated/ProjectSnapshot").ProjectSnapshot) => void): (() => void) => watchNext(projectId, callback),
  async command(command: NextCommand): Promise<NextCommandResult> {
    const native = tauri();
    if (native) { try { return await native.core.invoke<NextCommandResult>("next_command", { command }); } catch (error) { throw actionError(error, "Command failed"); } }
    const response = await fetch(nextBase + "/next/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
    const value = await response.json(); if (!response.ok) throw actionError(value, "Command failed"); return value as NextCommandResult;
  },
  vitals: (): Promise<Vitals> => tauri()?.core.invoke("next_vitals") ?? nextGet("/vitals"),
};
