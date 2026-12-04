import type { CheckoutList, CheckoutWatch, CheckoutEvent, WorkspacePlan, CloseoutPlan, SelectCheckout, CheckoutSelectionResult, CloseCheckoutResult } from "./contract-checkouts";
import type { WorkspaceSearchRequest, WorkspaceSearchEvent } from "./contract-search";
import type { ArtifactAction, ArtifactActionResult, ArtifactActionFailure, ParsedArtifactContent, ArtifactDrift, ArtifactsSnapshot } from "./contract-artifacts";
import type { ActionFailure, ArtifactContent, Decision, DecisionResult, HarnessDescriptor, HarnessId, InterruptChatResult, InterruptedRun, ItemActionResult, ModelDescriptor, QueueActionResult, QueueEditResult, QueueEditAction, QueueSnapshot, RespondToInput, RespondToInputResult, ResumeInterruptedRunResult, RetryErroredTurnResult, ReviewEvidence, ReviewFile, SendMessageInput, SendMessageResult, Snapshot, StartChatInput, StartChatResult, Transcript, Vitals } from "./contract";
import type { StreamMessage } from "./stream";
import type { MastApi } from "./types";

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
  const code = error?.code === "readOnly" ? "readOnly" : "failed";
  const message = typeof error?.message === "string" ? error.message : typeof error?.error === "string" ? error.error : typeof value === "string" ? value : fallback;
  return new ActionError(code, message);
}
let latestDecisions = new Map<string, Decision>();
let decisionCacheValid = false;
const decisionAttempts = new Map<string, { optionId: string; note: string | null; revision: string; at: number }>();
async function get<T>(path: string): Promise<T> {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`Bridge request failed: ${response.status}`);
  return response.json() as Promise<T>;
}
async function read<T>(path: string, input: Record<string, unknown>): Promise<T> {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `Bridge request failed: ${response.status}`);
  return value as T;
}
type ItemCommand =
  | { type: "setStatus"; itemId: string; status: "active" | "completed"; operationId: string }
  | { type: "createChild"; parentId: string; title: string; operationId: string }
  | { type: "rename"; itemId: string; title: string; operationId: string }
  | { type: "archiveChat"; chatId: string };
async function itemAction(command: ItemCommand): Promise<ItemActionResult> {
  const native = tauri();
  if (native) return native.core.invoke<ItemActionResult>("item_action", { command });
  const response = await fetch(`${base}/items/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const result = await response.json() as ItemActionResult | ActionFailure;
  if (!response.ok) throw result as ActionFailure;
  return result as ItemActionResult;
}
type QueueCommand =
  | { type: "move"; chatId: string; id: string; toIndex: number }
  | { type: "remove" | "sendNow" | "steerNow"; chatId: string; id: string }
  | { type: "beginEdit"; chatId: string; id: string; editorInstanceId: string }
  | { type: "renewEdit"; chatId: string; id: string; leaseId: string }
  | { type: "finishEdit"; chatId: string; id: string; leaseId: string; action: QueueEditAction; text: string | null };
async function queueAction<T extends QueueActionResult | QueueEditResult = QueueActionResult>(command: QueueCommand): Promise<T> {
  const native = tauri();
  if (native) return native.core.invoke<T>("queue_action", { command });
  const response = await fetch(`${base}/queue/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const result = await response.json() as T | ActionFailure;
  if (!response.ok) throw result as ActionFailure;
  return result as T;
}
/** Stop the previous search before replacing its query. */
function watchWorkspaceSearch(request: WorkspaceSearchRequest, onEvent: (event: WorkspaceSearchEvent) => void, onError: (error: string) => void): () => void {
  let stopped = false; let unlisten: (() => void) | undefined; let watchId: number | undefined;
  const controller = new AbortController();
  const delay = request.kind === "fileIndex" ? 0 : request.kind === "symbols" ? 120 : request.kind === "history" ? 70 : 150;
  const timer = window.setTimeout(() => {
    const native = tauri();
    if (native) {
      type Payload = { watchId: number; event?: WorkspaceSearchEvent; error?: string; done?: boolean };
      const pending: Payload[] = [];
      const receive = (payload: Payload) => {
        if (watchId === undefined) { pending.push(payload); return; }
        if (stopped || payload.watchId !== watchId) return;
        if (payload.event) onEvent(payload.event);
        if (payload.error) onError(payload.error);
        if (payload.done) { unlisten?.(); void native.core.invoke("stop_transcript", { watchId }); }
      };
      void native.event.listen<Payload>("mast-workspace-search", event => receive(event.payload)).then(async stop => {
        if (stopped) { stop(); return; }
        unlisten = stop; watchId = await native.core.invoke<number>("watch_workspace_search", { request });
        if (stopped) { stop(); await native.core.invoke("stop_transcript", { watchId }); return; }
        for (const item of pending) receive(item);
      }).catch((error: unknown) => { unlisten?.(); if (!stopped) onError(String(error)); });
      return;
    }
    void (async () => {
      const response = await fetch(`${base}/workspace/search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal: controller.signal });
      if (!response.ok || !response.body) throw new Error(`Search failed: ${response.status}`);
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      while (!stopped) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const message = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          const lines = message.split("\n");
          const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
          if (!data) continue;
          if (lines.includes("event: error")) onError(data); else onEvent(JSON.parse(data) as WorkspaceSearchEvent);
        }
      }
    })().catch((error: unknown) => { if (!stopped) onError(String(error)); });
  }, delay);
  return () => { stopped = true; window.clearTimeout(timer); controller.abort(); unlisten?.(); if (watchId !== undefined) void tauri()?.core.invoke("stop_transcript", { watchId }); };
}
function watchCheckout(chatId: string, kind: CheckoutWatch, onEvent: (event: CheckoutEvent) => void, onError: (message: string) => void): () => void {
  const native = tauri();
  if (native) {
    let disposed = false; let watchId: number | undefined; let unlisten: (() => void) | undefined;
    type Payload = { watchId: number; event?: CheckoutEvent; error?: string; done?: boolean };
    const pending: Payload[] = [];
    const receive = (payload: Payload) => {
      if (watchId === undefined) { pending.push(payload); return; }
      if (disposed || payload.watchId !== watchId) return;
      if (payload.event) onEvent(payload.event);
      if (payload.error) onError(payload.error);
      if (payload.done) { unlisten?.(); void native.core.invoke("stop_transcript", { watchId }); }
    };
    void native.event.listen<Payload>("mast-checkout", event => receive(event.payload)).then(async stop => {
      if (disposed) { stop(); return; }
      unlisten = stop; watchId = await native.core.invoke<number>("watch_checkout", { chatId, kind });
      if (disposed) { stop(); await native.core.invoke("stop_transcript", { watchId }); return; }
      for (const item of pending) receive(item);
    }).catch((error: unknown) => { unlisten?.(); if (!disposed) onError(String(error)); });
    return () => { disposed = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke("stop_transcript", { watchId }); };
  }
  const events = new EventSource(`${base}/checkouts/${encodeURIComponent(chatId)}/${encodeURIComponent(kind)}/events`);
  events.onmessage = event => onEvent(JSON.parse(event.data) as CheckoutEvent);
  events.onerror = () => onError("Checkout stream interrupted.");
  return () => events.close();
}
async function checkoutWrite<T>(command: string, path: string, payload: Record<string, unknown>, nativeArgs: Record<string, unknown>): Promise<T> {
  const native = tauri();
  if (native) return native.core.invoke<T>(command, nativeArgs);
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const value = await response.json(); if (!response.ok) throw value as ActionFailure; return value as T;
}
export const engineApi = {
  beginQueuedMessageEdit: (chatId: string, id: string, editorInstanceId: string): Promise<QueueEditResult> => queueAction<QueueEditResult>({ type: "beginEdit", chatId, id, editorInstanceId }),
  renewQueuedMessageEdit: (chatId: string, id: string, leaseId: string): Promise<QueueEditResult> => queueAction<QueueEditResult>({ type: "renewEdit", chatId, id, leaseId }),
  finishQueuedMessageEdit: (chatId: string, id: string, leaseId: string, action: QueueEditAction, text: string | null): Promise<QueueEditResult> => queueAction<QueueEditResult>({ type: "finishEdit", chatId, id, leaseId, action, text }),
  moveQueuedMessage: (chatId: string, id: string, toIndex: number): Promise<QueueActionResult> => queueAction({ type: "move", chatId, id, toIndex }),
  removeQueuedMessage: (chatId: string, id: string): Promise<QueueActionResult> => queueAction({ type: "remove", chatId, id }),
  sendQueuedMessageNow: (chatId: string, id: string): Promise<QueueActionResult> => queueAction({ type: "sendNow", chatId, id }),
  steerQueuedMessageNow: (chatId: string, id: string): Promise<QueueActionResult> => queueAction({ type: "steerNow", chatId, id }),
  listChatCheckouts: (chatId: string): Promise<CheckoutList> => tauri()?.core.invoke("list_chat_checkouts", { chatId }) ?? read("/checkouts/list", { chatId }),
  planChatWorkspace: (chatId: string, message: string): Promise<WorkspacePlan> => tauri()?.core.invoke("plan_chat_workspace", { chatId, message }) ?? read("/checkouts/plan-workspace", { chatId, message }),
  planChatCloseout: (chatId: string): Promise<CloseoutPlan> => tauri()?.core.invoke("plan_chat_closeout", { chatId }) ?? read("/checkouts/plan-closeout", { chatId }),
  setChatCheckout: (input: SelectCheckout): Promise<CheckoutSelectionResult> => checkoutWrite("set_chat_checkout", "/checkouts/select", { ...input }, { input }),
  closeChatCheckout: (chatId: string, operationId: string): Promise<CloseCheckoutResult> => checkoutWrite("close_chat_checkout", "/checkouts/close", { chatId, operationId }, { chatId, operationId }),
  watchCheckout,
  watchQueue(chatId: string, callback: (queue: QueueSnapshot) => void): () => void {
    const native = tauri();
    if (native) {
      let disposed = false; let watchId: number | undefined; let unlisten: (() => void) | undefined;
      const pending: { watchId: number; queue: QueueSnapshot }[] = [];
      void native.event.listen<{ watchId: number; queue: QueueSnapshot }>("mast-queue", event => {
        if (watchId === undefined) pending.push(event.payload);
        else if (!disposed && event.payload.watchId === watchId) callback(event.payload.queue);
      }).then(async stop => {
        if (disposed) { stop(); return; }
        unlisten = stop; watchId = await native.core.invoke<number>("watch_queue", { chatId });
        if (disposed) { await native.core.invoke("stop_transcript", { watchId }); return; }
        for (const item of pending) if (item.watchId === watchId) callback(item.queue);
        pending.length = 0;
      });
      return () => { disposed = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke("stop_transcript", { watchId }); };
    }
    const events = new EventSource(`${base}/queue/${encodeURIComponent(chatId)}/events`);
    events.onmessage = event => callback(JSON.parse(event.data) as QueueSnapshot);
    return () => events.close();
  },
  watchWorkspaceSearch,
  interruptedRuns: (): Promise<InterruptedRun[]> => tauri()?.core.invoke("list_interrupted_runs") ?? get("/interrupted-runs"),
  resumeInterruptedRun: async (chatId: string): Promise<ResumeInterruptedRunResult> => {
    const input = { chatId }; const native = tauri();
    if (native) return native.core.invoke<ResumeInterruptedRunResult>("resume_interrupted_run", input);
    const response = await fetch(`${base}/interrupted-runs/resume`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as ResumeInterruptedRunResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as ResumeInterruptedRunResult;
  },
  dismissInterruptedRun: async (chatId: string): Promise<void> => {
    const input = { chatId }; const native = tauri();
    if (native) { await native.core.invoke("dismiss_interrupted_run", input); return; }
    const response = await fetch(`${base}/interrupted-runs/dismiss`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    if (!response.ok) throw await response.json() as ActionFailure;
  },
  retryErroredTurn: async (chatId: string, errorEntryId: string): Promise<RetryErroredTurnResult> => {
    const input = { chatId, errorEntryId };
    const native = tauri();
    if (native) return native.core.invoke<RetryErroredTurnResult>("retry_errored_turn", input);
    const response = await fetch(`${base}/chats/retry-errored-turn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as RetryErroredTurnResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as RetryErroredTurnResult;
  },
  setItemStatus: (itemId: string, status: "active" | "completed", operationId: string): Promise<ItemActionResult> => itemAction({ type: "setStatus", itemId, status, operationId }),
  createChildItem: (parentId: string, title: string, operationId: string): Promise<ItemActionResult> => itemAction({ type: "createChild", parentId, title, operationId }),
  renameItem: (itemId: string, title: string, operationId: string): Promise<ItemActionResult> => itemAction({ type: "rename", itemId, title, operationId }),
  archiveChat: (chatId: string): Promise<ItemActionResult> => itemAction({ type: "archiveChat", chatId }),
  harnesses: (targetDeviceId?: string): Promise<HarnessDescriptor[]> => {
    const input = { targetDeviceId: targetDeviceId ?? null };
    return tauri()?.core.invoke("list_harnesses", input) ?? read("/harnesses", input);
  },
  models: (harness: HarnessId, targetDeviceId?: string): Promise<ModelDescriptor[]> => {
    const input = { harness, targetDeviceId: targetDeviceId ?? null };
    return tauri()?.core.invoke("list_models", input) ?? read("/models", input);
  },
  startChat: async (input: StartChatInput): Promise<StartChatResult> => {
    const native = tauri();
    if (native) return native.core.invoke<StartChatResult>("start_chat", { input });
    const response = await fetch(`${base}/chats/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as StartChatResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as StartChatResult;
  },
  respondToInput: async (input: RespondToInput): Promise<RespondToInputResult> => {
    const native = tauri();
    if (native) return native.core.invoke<RespondToInputResult>("respond_to_input", { ...input });
    const response = await fetch(`${base}/chats/respond-input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as RespondToInputResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as RespondToInputResult;
  },
  interruptChat: async (chatId: string): Promise<InterruptChatResult> => {
    const native = tauri();
    if (native) return native.core.invoke<InterruptChatResult>("interrupt_chat", { chatId });
    const response = await fetch(`${base}/chats/interrupt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId }) });
    const result = await response.json() as InterruptChatResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as InterruptChatResult;
  },
  sendMessage: async (input: SendMessageInput): Promise<SendMessageResult> => {
    const native = tauri();
    if (native) return native.core.invoke<SendMessageResult>("send_message", { ...input });
    const response = await fetch(`${base}/messages/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as SendMessageResult | ActionFailure;
    if (!response.ok) throw result as ActionFailure;
    return result as SendMessageResult;
  },
  artifactAction: async (action: ArtifactAction): Promise<ArtifactActionResult> => {
    const native = tauri();
    if (native) return native.core.invoke("artifact_action", { action });
    const response = await fetch(`${base}/artifacts/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
    const value = await response.json() as ArtifactActionResult | ArtifactActionFailure;
    if (!response.ok) throw value;
    return value as ArtifactActionResult;
  },
  getParsedArtifactContent: (artifactId: string): Promise<ParsedArtifactContent> =>
    tauri()?.core.invoke("get_parsed_artifact_content", { artifactId }) ?? get(`/artifacts/${encodeURIComponent(artifactId)}/parsed`),
  getArtifactDrift: (artifactId: string): Promise<ArtifactDrift> =>
    tauri()?.core.invoke("get_artifact_drift", { artifactId }) ?? get(`/artifacts/${encodeURIComponent(artifactId)}/drift`),
  watchArtifacts(spaceId: string, callback: (snapshot: ArtifactsSnapshot) => void): () => void {
    const native = tauri();
    if (native) {
      let disposed = false; let watchId: number | undefined; let unlisten: (() => void) | undefined;
      const pending: { watchId: number; snapshot: ArtifactsSnapshot }[] = [];
      void native.event.listen<{ watchId: number; snapshot: ArtifactsSnapshot }>("mast-artifacts", event => {
        if (watchId === undefined) pending.push(event.payload);
        else if (!disposed && event.payload.watchId === watchId) callback(event.payload.snapshot);
      }).then(async stop => {
        if (disposed) { stop(); return; }
        unlisten = stop; watchId = await native.core.invoke<number>("watch_artifacts", { spaceId });
        if (disposed) { await native.core.invoke("stop_transcript", { watchId }); return; }
        for (const item of pending) if (item.watchId === watchId) callback(item.snapshot);
      });
      return () => { disposed = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke("stop_transcript", { watchId }); };
    }
    const events = new EventSource(`${base}/spaces/${encodeURIComponent(spaceId)}/artifacts/events`);
    events.onmessage = event => callback(JSON.parse(event.data) as ArtifactsSnapshot);
    return () => events.close();
  },
  getArtifactContent: (artifactId: string): Promise<ArtifactContent> =>
    tauri()?.core.invoke("get_artifact_content", { artifactId }) ?? get(`/artifacts/${encodeURIComponent(artifactId)}`),
  getReview: (chatId: string, reference: string, since: boolean): Promise<ReviewEvidence> => {
    const input = { chatId, reference, since };
    return tauri()?.core.invoke("get_review", input) ?? read("/review", input);
  },
  getReviewFile: (chatId: string, reference: string, path: string, checksum: string): Promise<ReviewFile> => {
    const input = { chatId, reference, path, checksum };
    return tauri()?.core.invoke("get_review_file", input) ?? read("/review/file", input);
  },
  addReviewDraft: (input: { chatId: string; reference: string; path: string; checksum: string; line: number; side: "left" | "right"; body: string }): Promise<{ status: string }> =>
    tauri()?.core.invoke("add_review_draft", input) ?? read("/review/drafts", input),
  getSnapshot: async (): Promise<Snapshot> => {
    const snapshot = await (tauri()?.core.invoke<Snapshot>("get_snapshot") ?? get<Snapshot>("/snapshot"));
    latestDecisions = new Map(snapshot.decisions.map(decision => [decision.id, decision]));
    decisionCacheValid = true;
    return snapshot;
  },
  getTranscript: (chatId: string): Promise<Transcript> =>
    tauri()?.core.invoke("get_transcript", { chatId }) ?? get(`/transcript/${encodeURIComponent(chatId)}`),
  getVitals: (): Promise<Vitals> => tauri()?.core.invoke("get_vitals") ?? get("/vitals"),
  setReadOnly: async (readOnly: boolean): Promise<void> => {
    const native = tauri();
    if (native) return native.core.invoke('set_read_only', { readOnly });
    const response = await fetch(`${base}/read-only`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ readOnly }) });
    if (!response.ok) throw new Error(`Bridge request failed: ${response.status}`);
  },
  resolveDecision: async (decisionId: string, optionId: string, note?: string): Promise<DecisionResult> => {
    if (!decisionCacheValid) throw new Error('The request is no longer available.');
    const decision = latestDecisions.get(decisionId);
    const noteValue = note ?? null;
    const previous = decisionAttempts.get(decisionId);
    const retry = previous && Date.now() - previous.at < 600_000 && previous.optionId === optionId && previous.note === noteValue ? previous : undefined;
    if (retry && decision && retry.revision !== decision.revision) {
      decisionAttempts.delete(decisionId);
      throw new Error('The request changed. Refresh and review it again.');
    }
    const revision = retry?.revision ?? decision?.revision;
    if (!revision) throw new Error('The request is no longer available.');
    decisionAttempts.set(decisionId, { optionId, note: noteValue, revision, at: Date.now() });
    const input = { decisionId, optionId, note: noteValue, revision };
    const native = tauri();
    if (native) {
      try { return await native.core.invoke<DecisionResult>('resolve_decision', input); }
      catch (error) { throw actionError(error, 'Mast could not take that.'); }
    }
    const response = await fetch(`${base}/decisions/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const result = await response.json() as DecisionResult | ActionFailure;
    if (!response.ok) throw actionError(result, `Bridge request failed: ${response.status}`);
    return result as DecisionResult;
  },
  watchTranscript(chatId: string, callback: (transcript: Transcript) => void): () => void {
    const native = tauri();
    if (native) {
      let disposed = false; let watchId: number | undefined; let unlisten: (() => void) | undefined;
      const pending: { watchId: number; transcript: Transcript }[] = [];
      void native.event.listen<{ watchId: number; transcript: Transcript }>('mast-transcript', event => {
        if (watchId === undefined) pending.push(event.payload);
        else if (event.payload.watchId === watchId && !disposed) callback(event.payload.transcript);
      }).then(async stop => {
        if (disposed) { stop(); return; }
        unlisten = stop;
        watchId = await native.core.invoke<number>('watch_transcript', { chatId });
        if (disposed) { await native.core.invoke('stop_transcript', { watchId }); return; }
        for (const item of pending) if (item.watchId === watchId) callback(item.transcript);
        pending.length = 0;
      });
      return () => { disposed = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke('stop_transcript', { watchId }); };
    }
    const events = new EventSource(`${base}/transcript/${encodeURIComponent(chatId)}/events`);
    events.onmessage = event => callback(JSON.parse(event.data) as Transcript);
    return () => events.close();
  },
  subscribe(callback: (message: StreamMessage) => void): () => void {
    let sequence: number | null = null;
    const receive = (message: StreamMessage) => {
      if (!("type" in message) || message.type === "snapshot") {
        latestDecisions = new Map(message.snapshot.decisions.map(decision => [decision.id, decision]));
        decisionCacheValid = true;
        sequence = "type" in message ? message.seq : null;
      } else if (sequence === null || message.seq !== sequence + 1) {
        // The subscriber must reconnect for a full snapshot; refuse stale actions meanwhile.
        latestDecisions.clear();
        decisionCacheValid = false;
        sequence = null;
      } else {
        for (const id of message.removes.decisions) latestDecisions.delete(id);
        for (const decision of message.upserts.decisions) latestDecisions.set(decision.id, decision);
        sequence = message.seq;
      }
      callback(message);
    };
    const native = tauri();
    if (native) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void native.event
        .listen<StreamMessage>("mast-snapshot", (event) => receive(event.payload))
        .then(async (stop) => {
          if (disposed) {
            stop();
            return;
          }
          unlisten = stop;
          await native.core.invoke("subscribe");
        })
        .catch((error: unknown) => {
          // A missing Tauri permission used to fail here silently and leave the app on its first partial snapshot.
          console.error("Mast Next could not subscribe to bridge updates", error);
        });
      return () => {
        disposed = true;
        unlisten?.();
      };
    }
    const events = new EventSource(`${base}/events`);
    events.onmessage = (event) => receive(JSON.parse(event.data) as StreamMessage);
    return () => events.close();
  },
};

/** Select the real bridge explicitly; browser development otherwise uses the mock. */
export function selectMastApi(mock: MastApi): MastApi {
  const env = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env;
  return env?.VITE_MAST_API === 'bridge' || (env?.VITE_MAST_API !== 'mock' && tauri()) ? engineApi : mock;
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
export const nextApi = {
  watchWorkspaceSearch(request: import("./generated/bridge/commands").SearchRequest, callback: (event: import("./contract-search").WorkspaceSearchEvent) => void, onError: (message: string) => void): () => void {
    const native=tauri();let stopped=false;let watchId:number|undefined;let unlisten:(()=>void)|undefined;
    if (!native) {const source=new EventSource(`${nextBase}/next/search/events?request=${encodeURIComponent(JSON.stringify(request))}`);source.onmessage=event=>{if(!stopped) callback(JSON.parse(event.data));};source.addEventListener("complete",()=>source.close());source.onerror=()=>{if(!stopped) onError("Search stream interrupted.");source.close();};return ()=>{stopped=true;source.close();};}
    type Payload={watchId:number;frame:import("./contract-search").WorkspaceSearchEvent};const pending:Payload[]=[];
    const receive=(value:Payload)=>{if(watchId===undefined){pending.push(value);return;}if(!stopped && value.watchId===watchId)callback(value.frame);};
    void native.event.listen<Payload>("mast-next-search",event=>receive(event.payload)).then(async stop=>{if(stopped){stop();return;}unlisten=stop;watchId=await native.core.invoke<number>("next_watch_workspace_search",{request});if(stopped){stop();await native.core.invoke("next_stop_workspace_search",{watchId});return;}pending.forEach(receive);}).catch((error:unknown)=>{unlisten?.();if(!stopped)onError(String(error));});
    return ()=>{stopped=true;unlisten?.();if(watchId!==undefined)void native.core.invoke("next_stop_workspace_search",{watchId});};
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
  getGlobal: (): Promise<import("./generated/GlobalSnapshot").GlobalSnapshot> => tauri()?.core.invoke("next_global") ?? nextGet("/next/global"),
  getProject: (projectId: string): Promise<import("./generated/ProjectSnapshot").ProjectSnapshot> => tauri()?.core.invoke("next_project", { projectId }) ?? nextGet(`/next/projects/${encodeURIComponent(projectId)}`),
  watchGlobal: (callback: (snapshot: import("./generated/GlobalSnapshot").GlobalSnapshot) => void): (() => void) => watchNext(null, callback),
  watchProject: (projectId: string, callback: (snapshot: import("./generated/ProjectSnapshot").ProjectSnapshot) => void): (() => void) => watchNext(projectId, callback),
  async command(command: NextCommand): Promise<NextCommandResult> {
    const native = tauri();
    if (native) { try { return await native.core.invoke<NextCommandResult>("next_command", { command }); } catch (error) { throw actionError(error, "Command failed"); } }
    const response = await fetch(nextBase + "/next/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
    const value = await response.json(); if (!response.ok) throw actionError(value, "Command failed"); return value as NextCommandResult;
  },
  async setReadOnly(readOnly: boolean): Promise<void> {
    const native = tauri();
    if (native) { await native.core.invoke("next_set_read_only", { readOnly }); return; }
    const response = await fetch(nextBase + "/next/read-only", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ readOnly }) });
    if (!response.ok) throw actionError(await response.json(), "Read-only setting failed");
  },
  async readOnly(): Promise<boolean> { const native = tauri(); return native ? native.core.invoke<boolean>("next_read_only") : (await nextGet<{ readOnly: boolean }>("/next/read-only")).readOnly; },
  vitals: (): Promise<Vitals> => tauri()?.core.invoke("next_vitals") ?? nextGet("/vitals"),
};
