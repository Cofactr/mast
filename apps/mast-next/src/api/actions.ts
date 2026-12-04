import { useBridge, transport } from "./bridge";

/** One harness (a coding agent) Mast can start a chat with. */
export interface HarnessOption {
  id: string;
  label: string;
}
/** A model, the reasoning levels it offers, and its own settings (each a list of choices with a default). */
export interface ModelChoice {
  id: string;
  label: string;
  reasoningLevels: string[];
  options: { id: string; label: string; choices: { id: string; label: string }[]; defaultChoice: string }[];
}
export interface LaunchConfig {
  harness: string;
  model: string | null;
  reasoning: string | null;
  modelOptions: Record<string, string>;
}
/** What Mast's own picker chooses before you touch it: Claude Code's built-in default model when offered, else the first; reasoning High, else Medium, else the first level. */
export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
export const defaultModel = (models: ModelChoice[]): ModelChoice | undefined =>
  models.find((m) => m.id === DEFAULT_CLAUDE_MODEL) ?? models[0];
export const defaultReasoning = (levels: string[]): string | null =>
  levels.includes("high") ? "high" : levels.includes("medium") ? "medium" : (levels[0] ?? null);
export const defaultOptions = (m: ModelChoice | undefined): Record<string, string> =>
  Object.fromEntries((m?.options ?? []).map((o) => [o.id, o.defaultChoice]));
/** Claude Code first when it is there, else the first harness. */
export const defaultHarness = (list: HarnessOption[]): string => (list.find((h) => h.id === "claude-code") ?? list[0])?.id ?? "";

/** An image staged for a message. The uploadId is made once when the file is attached and stays the same across retries. */
/** A run Mast's restart cut off. `exhausted`: Mast ran out of resume attempts; `stale`: too old to resume on its own; `resumed`: Mast already did. */
export interface InterruptedRun {
  chatId: string;
  interruptedAtMs: number;
  outcome: "resumed" | "exhausted" | "stale";
}
export interface Attachment {
  uploadId: string;
  fileName: string;
  /** Base64 bytes. */
  data: string;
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
  config: LaunchConfig;
  /** "new" starts the chat in its own worktree; "shared" works in the project's own checkout. */
  worktree: "new" | "shared";
}
export interface ActionResult {
  status: "done" | "confirmationRequired";
  itemId?: string | null;
}
/**
 * What Mast Next can ask Mast to do. Defined here, not in the contract: the bridge's write functions are adapted to this interface in one
 * place, so the views do not change when they land. Every call happens only with Read-only off. A rejected promise carries a message in
 * plain words that the views show as is.
 */
export interface ActionsApi {
  /** True when starting a chat does not carry the agent, model and reasoning picked: the dialog says so. */
  ignoresConfig?: boolean;
  /** "queued" when the agent is busy and will read the message after its current turn. */
  sendMessage(chatId: string, text: string, attachments?: Attachment[]): Promise<{ status: "sent" | "queued" }>;
  /** The first call answers confirmationRequired; the same call again within a few seconds stops the chat. */
  /** Answer the agent's open prompt. A prompt that changed since it was shown is refused. */
  answerInput(chatId: string, requestId: string, answers: InputAnswer[]): Promise<{ status: "sent" }>;
  /** Listing is a read and works with Read-only on; resuming and dismissing are writes. */
  interruptedRuns(): Promise<InterruptedRun[]>;
  resumeRun(chatId: string): Promise<{ resumed: boolean }>;
  dismissRun(chatId: string): Promise<void>;
  /** Retry the turn that ended in an error. `retried: false` when Mast finds it can no longer be retried. */
  retryTurn(chatId: string, errorEntryId: string): Promise<{ retried: boolean }>;
  stopChat(chatId: string): Promise<{ status: "confirmationRequired" | "stopped" }>;
  startChat(request: StartChatRequest): Promise<{ chatId: string }>;
  /** The harnesses that are installed and on. */
  harnesses(): Promise<HarnessOption[]>;
  models(harness: string): Promise<ModelChoice[]>;
  /** "confirmationRequired": ask, then call again the same way to go ahead (finishing an item with open requests, archiving a chat). */
  setItemDone(itemId: string, done: boolean): Promise<ActionResult>;
  addChildItem(parent: WorkTarget, title: string): Promise<ActionResult>;
  renameItem(itemId: string, title: string): Promise<ActionResult>;
  archiveChat(chatId: string): Promise<ActionResult>;
}

/** The text shown wherever an action waits for Read-only to go off. */
export const READ_ONLY_HINT = "Read-only: turn off in Layers to act here";

/** Whether this window can act now, and the actions to do it with. `api` is null in read-only mode or when the bridge has none. */
/** The actions even with Read-only on, for reads that are not writes. */
export const readActions = () => transport.api?.actions ?? null;
export function useActions(): { api: ActionsApi | null; readOnly: boolean; available: boolean } {
  const { snapshot } = useBridge();
  const api = transport.api?.actions ?? null;
  return { api: snapshot.readOnly ? null : api, readOnly: snapshot.readOnly, available: !!api };
}
