import type { Snapshot, SnapshotDelta, Transcript, Vitals } from "./contract";
import type { MastApi } from "./types";

interface TauriApi {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
}
const tauri = () => (window as Window & { __TAURI__?: TauriApi }).__TAURI__;
const base = "http://127.0.0.1:5181";
async function get<T>(path: string): Promise<T> {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`Bridge request failed: ${response.status}`);
  return response.json() as Promise<T>;
}
export const engineApi = {
  getSnapshot: (): Promise<Snapshot> => tauri()?.core.invoke("get_snapshot") ?? get("/snapshot"),
  getTranscript: (chatId: string): Promise<Transcript> =>
    tauri()?.core.invoke("get_transcript", { chatId }) ?? get(`/transcript/${encodeURIComponent(chatId)}`),
  getVitals: (): Promise<Vitals> => tauri()?.core.invoke("get_vitals") ?? get("/vitals"),
  subscribe(callback: (delta: SnapshotDelta) => void): () => void {
    const native = tauri();
    if (native) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void native.event
        .listen<SnapshotDelta>("mast-snapshot", (event) => callback(event.payload))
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
    events.onmessage = (event) => callback(JSON.parse(event.data) as SnapshotDelta);
    return () => events.close();
  },
};

/** Select the real bridge explicitly; browser development otherwise uses the mock. */
export function selectMastApi(mock: MastApi): MastApi {
  const env = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env;
  return env?.VITE_MAST_API === 'bridge' || (env?.VITE_MAST_API !== 'mock' && tauri()) ? engineApi : mock;
}
