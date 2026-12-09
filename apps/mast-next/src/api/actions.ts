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
/** A chat on a project's plan, opened beside the planner chat. The planner chat is not touched. */
export interface StartSideChatRequest {
  projectId: string;
  plannerChatId: string;
  prompt: string;
  harness: string;
  model: string | null;
}
export interface ActionResult {
  status: "done" | "confirmationRequired";
  itemId?: string | null;
}
/**
 * What Mast Next can ask Mast to do. Defined here, not in the contract: the bridge's write functions are adapted to this interface in one
 * place, so the views do not change when they land. A rejected promise carries a message in
 * plain words that the views show as is.
 */
export interface ActionsApi {
  /** "queued" when the agent is busy and will read the message after its current turn. */
  sendMessage(chatId: string, text: string, attachments?: Attachment[]): Promise<{ status: "sent" | "queued" }>;
  /** The first call answers confirmationRequired; the same call again within a few seconds stops the chat. */
  /** Answer the agent's open prompt. A prompt that changed since it was shown is refused. */
  answerInput(chatId: string, requestId: string, answers: InputAnswer[]): Promise<{ status: "sent" }>;
  /** Listing is a read; resuming and dismissing are writes. */
  interruptedRuns(): Promise<InterruptedRun[]>;
  resumeRun(chatId: string): Promise<{ resumed: boolean }>;
  dismissRun(chatId: string): Promise<void>;
  /** Retry the turn that ended in an error. `retried: false` when Mast finds it can no longer be retried. */
  retryTurn(chatId: string, errorEntryId: string): Promise<{ retried: boolean }>;
  stopChat(chatId: string): Promise<{ status: "confirmationRequired" | "stopped" }>;
  startChat(request: StartChatRequest): Promise<{ chatId: string }>;
  /** A new chat on the project's plan, beside its planner chat. */
  startSideChat(request: StartSideChatRequest): Promise<{ chatId: string }>;
  /** The harnesses that are installed and on. */
  harnesses(): Promise<HarnessOption[]>;
  models(harness: string): Promise<ModelChoice[]>;
  /** "confirmationRequired": ask, then call again the same way to go ahead (finishing an item with open requests, archiving a chat). */
  setItemDone(itemId: string, done: boolean): Promise<ActionResult>;
  addChildItem(parent: WorkTarget, title: string): Promise<ActionResult>;
  renameItem(itemId: string, title: string): Promise<ActionResult>;
  archiveChat(chatId: string): Promise<ActionResult>;
}

/** The actions, for reads and writes alike. Null when the bridge has none. */
export const readActions = () => transport.api?.actions ?? null;
export function useActions(): { api: ActionsApi | null; available: boolean } {
  useBridge();
  const api = transport.api?.actions ?? null;
  return { api, available: !!api };
}
