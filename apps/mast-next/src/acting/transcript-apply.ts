import type { TranscriptDelta, TranscriptFrame, TranscriptMessage } from "../api/generated/bridge/transcripts";

/** The result of applying a frame; `desynced` means the length did not match and the watch must restart for a fresh reset. */
export interface Applied {
  messages: TranscriptMessage[];
  desynced: boolean;
}
const isReset = (f: TranscriptFrame): f is Extract<TranscriptFrame, { reset: unknown }> => "reset" in f;

/** A reset replaces the transcript; a delta removes, upserts after its anchor (null = head), and appends text to one part. */
export function applyFrame(current: TranscriptMessage[], frame: TranscriptFrame): Applied {
  if (isReset(frame)) return { messages: frame.reset, desynced: false };
  const d = frame as TranscriptDelta;
  let list = current.filter((m) => !d.remove.includes(m.id));
  for (const u of d.upsert) {
    list = list.filter((m) => m.id !== u.entry.id);
    const at = u.after === null ? 0 : list.findIndex((m) => m.id === u.after) + 1;
    // an unknown anchor is a desync; keep going and let the count check restart the watch
    list.splice(at, 0, u.entry);
  }
  let desynced = false;
  for (const a of d.append) {
    const entry = list.find((m) => m.id === a.entry);
    const part = entry?.parts.find((p) => p.id === a.part);
    if (!entry || !part) {
      desynced = true;
      continue;
    }
    const text = `${part.text ?? ""}${a.text}`;
    if (text.length !== a.len) desynced = true;
    list = list.map((m) => (m === entry ? { ...m, parts: m.parts.map((p) => (p === part ? { ...p, text } : p)) } : m));
  }
  return { messages: list, desynced: desynced || list.length !== d.count };
}
