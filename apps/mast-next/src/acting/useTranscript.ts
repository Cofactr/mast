import { useEffect, useState } from "react";
import { nextApi } from "../api/engine";
import { toMsgs } from "./transcript";
import { applyFrame } from "./transcript-apply";
import type { TranscriptMessage } from "../api/generated/bridge/transcripts";
import type { Msg } from "../concepts/chat/Chat";

export interface TranscriptState {
  msgs: Msg[];
  ready: boolean;
  error: string | null;
}
/** One chat's conversation from the bridge: the stream's reset replaces it, deltas patch it, and a length mismatch resubscribes for a new reset. */
export function useTranscript(chatId: string): TranscriptState {
  const [state, setState] = useState<{ messages: TranscriptMessage[]; ready: boolean; error: string | null }>({
    messages: [],
    ready: false,
    error: null,
  });
  useEffect(() => {
    let stop = () => {};
    let live = true;
    let messages: TranscriptMessage[] = [];
    const start = () => {
      stop = nextApi.watchTranscript(
        chatId,
        (frame) => {
          if (!live) return;
          const next = applyFrame(messages, frame);
          if (next.desynced) {
            stop();
            messages = [];
            start();
            return;
          }
          messages = next.messages;
          setState({ messages, ready: true, error: null });
        },
        (error) => live && setState((s) => ({ ...s, error })),
      );
    };
    setState({ messages: [], ready: false, error: null });
    start();
    return () => {
      live = false;
      stop();
    };
  }, [chatId]);
  return { msgs: toMsgs(state.messages), ready: state.ready, error: state.error };
}
