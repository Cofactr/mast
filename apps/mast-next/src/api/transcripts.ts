import type { TranscriptFrame } from "./generated/bridge/transcripts";

interface NativeApi {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
}

/** Subscribe to raw engine transcript frames; a reset is sent before deltas. */
export function watchTranscript(
  native: NativeApi | undefined, base: string, chatId: string,
  callback: (frame: TranscriptFrame) => void, onError: (message: string) => void,
): () => void {
  let stopped = false;
  if (!native) {
    const source = new EventSource(`${base}/next/chats/${encodeURIComponent(chatId)}/transcript/events`);
    source.onmessage = (event) => {
      if (stopped) return;
      try { callback(JSON.parse(event.data) as TranscriptFrame); }
      catch { stopped = true; source.close(); onError("Invalid transcript frame."); }
    };
    source.onerror = () => { if (!stopped) { stopped = true; source.close(); onError("Transcript stream interrupted."); } };
    return () => { stopped = true; source.close(); };
  }
  type Payload = { watchId: number; frame?: TranscriptFrame; error?: string };
  let watchId: number | undefined;
  let unlisten: (() => void) | undefined;
  const pending: Payload[] = [];
  const stop = () => { stopped = true; unlisten?.(); if (watchId !== undefined) void native.core.invoke("next_stop_transcript", { watchId }); };
  const receive = (payload: Payload) => {
    if (watchId === undefined) { pending.push(payload); return; }
    if (stopped || payload.watchId !== watchId) return;
    if (payload.error) { stop(); onError(payload.error); }
    else if (payload.frame) callback(payload.frame);
  };
  void native.event.listen<Payload>("mast-next-transcript", (event) => receive(event.payload)).then(async (remove) => {
    if (stopped) { remove(); return; }
    unlisten = remove;
    watchId = await native.core.invoke<number>("next_watch_transcript", { chatId });
    if (stopped) { remove(); await native.core.invoke("next_stop_transcript", { watchId }); return; }
    pending.forEach(receive);
  }).catch((error: unknown) => { unlisten?.(); if (!stopped) { stopped = true; onError(String(error)); } });
  return stop;
}
