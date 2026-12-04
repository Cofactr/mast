import type { ActionsApi } from "./actions.ts";
import type { InterruptChatResult, RespondToInput, RespondToInputResult, SendMessageInput, SendMessageResult } from "./contract.ts";
import type { MastApi } from "./types.ts";

/** The bridge functions that exist so far. Each lands here and nowhere else; the views only see ActionsApi. */
export interface BridgeWrites {
  sendMessage?(input: SendMessageInput): Promise<SendMessageResult>;
  respondToInput?(input: RespondToInput): Promise<RespondToInputResult>;
  interruptChat?(chatId: string): Promise<InterruptChatResult>;
}
const notYet = () => Promise.reject(new Error("Mast can’t do that from here yet. Use Mast."));
const newId = () => globalThis.crypto?.randomUUID?.() ?? `m-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Adapt the real bridge to ActionsApi. A message keeps one id across retries of the same text, so Mast never sends it twice. */
export function bridgeActions(writes: BridgeWrites): ActionsApi {
  const ids = new Map<string, string>();
  return {
    sendMessage: async (chatId, text) => {
      if (!writes.sendMessage) return notYet();
      const key = `${chatId}\n${text}`;
      const messageId = ids.get(key) ?? newId();
      ids.set(key, messageId);
      const r = await writes.sendMessage({ chatId, text, messageId });
      ids.delete(key);
      return r;
    },
    answerInput: (chatId, requestId, answers) => (writes.respondToInput ? writes.respondToInput({ chatId, requestId, answers }) : notYet()),
    stopChat: (chatId) => (writes.interruptChat ? writes.interruptChat(chatId) : notYet()),
    startChat: notYet,
    harnesses: async () => [],
    setItemDone: notYet,
    addChildItem: notYet,
    renameItem: notYet,
    archiveChat: notYet,
  };
}
/** The API with its writes adapted. It is the same object, not a copy: views compare transport.api with engineApi to know they run on the real bridge. The mock brings its own actions. */
export function withActions(api: MastApi): MastApi {
  if (!api.actions) api.actions = bridgeActions(api as BridgeWrites);
  return api;
}
