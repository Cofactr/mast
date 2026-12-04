import { useBridge, transport } from "./bridge";

/** One harness (a coding agent) and the models it offers. */
export interface HarnessOption {
  id: string;
  label: string;
  models: { id: string; label: string }[];
}
/** One question of an agent's prompt, and the labels chosen or typed for it. */
export interface InputAnswer {
  questionId: string;
  labels: string[];
}
export type WorkTarget = { kind: "project" | "item"; id: string };
export interface StartChatRequest {
  target: WorkTarget;
  prompt: string;
  harness: string;
  model: string;
  /** "new" starts the chat in its own worktree; "shared" works in the project's own checkout. */
  worktree: "new" | "shared";
}
/**
 * What Mast Next can ask Mast to do. Defined here, not in the contract: the bridge's write functions are adapted to this interface in one
 * place, so the views do not change when they land. Every call happens only with Read-only off. A rejected promise carries a message in
 * plain words that the views show as is.
 */
export interface ActionsApi {
  /** "queued" when the agent is busy and will read the message after its current turn. */
  sendMessage(chatId: string, text: string): Promise<{ status: "sent" | "queued" }>;
  /** The first call answers confirmationRequired; the same call again within a few seconds stops the chat. */
  /** Answer the agent's open prompt. A prompt that changed since it was shown is refused. */
  answerInput(chatId: string, requestId: string, answers: InputAnswer[]): Promise<{ status: "sent" }>;
  stopChat(chatId: string): Promise<{ status: "confirmationRequired" | "stopped" }>;
  startChat(request: StartChatRequest): Promise<{ chatId: string }>;
  harnesses(): Promise<HarnessOption[]>;
  setItemDone(itemId: string, done: boolean): Promise<void>;
  addChildItem(parent: WorkTarget, title: string): Promise<{ itemId: string }>;
  renameItem(itemId: string, title: string): Promise<void>;
  archiveChat(chatId: string): Promise<void>;
}

/** The text shown wherever an action waits for Read-only to go off. */
export const READ_ONLY_HINT = "Read-only: turn off in Layers to act here";

/** Whether this window can act now, and the actions to do it with. `api` is null in read-only mode or when the bridge has none. */
export function useActions(): { api: ActionsApi | null; readOnly: boolean; available: boolean } {
  const { snapshot } = useBridge();
  const api = transport.api?.actions ?? null;
  return { api: snapshot.readOnly ? null : api, readOnly: snapshot.readOnly, available: !!api };
}
