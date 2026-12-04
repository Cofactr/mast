import type { DecisionResult, Snapshot, SnapshotDelta, Transcript, Vitals } from "./contract";
import type { MastApi } from "./types";

interface TauriApi {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
}
const tauri = () => (window as Window & { __TAURI__?: TauriApi }).__TAURI__;
const base = "http://127.0.0.1:5181";
let latestSnapshot: Snapshot | undefined;
const decisionAttempts = new Map<string, { optionId: string; note: string | null; revision: string; at: number }>();
async function get<T>(path: string): Promise<T> {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`Bridge request failed: ${response.status}`);
  return response.json() as Promise<T>;
}
export const engineApi = {
  getSnapshot: async (): Promise<Snapshot> => {
    const snapshot = await (tauri()?.core.invoke<Snapshot>("get_snapshot") ?? get<Snapshot>("/snapshot"));
    latestSnapshot = snapshot;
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
    const decision = latestSnapshot?.decisions.find(item => item.id === decisionId);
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
    if (native) return native.core.invoke<DecisionResult>('resolve_decision', input);
    const response = await fetch(`${base}/decisions/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const result = await response.json() as DecisionResult & { error?: string };
    if (!response.ok) throw new Error(result.error ?? `Bridge request failed: ${response.status}`);
    return result;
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
  subscribe(callback: (delta: SnapshotDelta) => void): () => void {
    const native = tauri();
    if (native) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void native.event
        .listen<SnapshotDelta>("mast-snapshot", (event) => { latestSnapshot = event.payload.snapshot; callback(event.payload); })
        .then(async (stop) => {
          if (disposed) {
            stop();
            return;
          }
          unlisten = stop;
          await native.core.invoke("subscribe");
        });
      return () => {
        disposed = true;
        unlisten?.();
      };
    }
    const events = new EventSource(`${base}/events`);
    events.onmessage = (event) => { const delta = JSON.parse(event.data) as SnapshotDelta; latestSnapshot = delta.snapshot; callback(delta); };
    return () => events.close();
  },
};

/** Select the real bridge explicitly; browser development otherwise uses the mock. */
export function selectMastApi(mock: MastApi): MastApi {
  const env = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env;
  return env?.VITE_MAST_API === 'bridge' || (env?.VITE_MAST_API !== 'mock' && tauri()) ? engineApi : mock;
}
