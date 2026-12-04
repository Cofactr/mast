import type { ActionsApi } from "./actions.ts";
import type {
  HarnessDescriptor,
  Item,
  HarnessId,
  InterruptChatResult,
  ModelDescriptor,
  ReasoningLevel,
  StartChatInput,
  StartChatResult,
  RespondToInput,
  RespondToInputResult,
  SendMessageInput,
  SendMessageResult,
} from "./contract.ts";
import type { MastApi } from "./types.ts";

/** The bridge functions that exist so far. Each lands here and nowhere else; the views only see ActionsApi. */
export interface BridgeWrites {
  sendMessage?(input: SendMessageInput): Promise<SendMessageResult>;
  harnesses?(): Promise<HarnessDescriptor[]>;
  models?(harness: HarnessId): Promise<ModelDescriptor[]>;
  startChat?(input: StartChatInput): Promise<StartChatResult>;
  respondToInput?(input: RespondToInput): Promise<RespondToInputResult>;
  interruptChat?(chatId: string): Promise<InterruptChatResult>;
}
/** The item a chat on this target starts on: the item itself, or a project's own top item. */
function itemFor(t: { kind: "project" | "item"; id: string }, all: Item[]): string | null {
  if (t.kind === "item") return t.id;
  const items = all.filter((i) => i.projectId === t.id);
  return (items.find((i) => i.isProject) ?? items.find((i) => !i.parentId) ?? items[0])?.id ?? null;
}
const worktreeName = (prompt: string) =>
  prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .slice(0, 5)
    .join("-") || "chat";
const notYet = () => Promise.reject(new Error("Mast can’t do that from here yet. Use Mast."));
const newId = () => globalThis.crypto?.randomUUID?.() ?? `m-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Adapt the real bridge to ActionsApi. A message keeps one id across retries of the same text, so Mast never sends it twice. */
export function bridgeActions(writes: BridgeWrites, items: () => Item[] = () => []): ActionsApi {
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
    harnesses: async () =>
      writes.harnesses
        ? (await writes.harnesses()).filter((h) => h.installed && h.enabled !== false).map((h) => ({ id: h.id, label: h.name }))
        : [],
    models: async (harness) => (writes.models ? await writes.models(harness as HarnessId) : []),
    startChat: async (req) => {
      if (!writes.startChat) return notYet();
      const itemId = itemFor(req.target, items());
      if (!itemId) throw new Error("This project has no item to start a chat on. Use Mast.");
      const key = JSON.stringify(req);
      const operationId = ids.get(key) ?? newId();
      ids.set(key, operationId);
      const r = await writes.startChat({
        itemId,
        prompt: req.prompt,
        config: {
          ...req.config,
          harness: req.config.harness as HarnessId,
          reasoning: req.config.reasoning as ReasoningLevel | null,
          sandbox: "workspace-write",
          autoApprove: false,
        },
        worktree: req.worktree === "new" ? { type: "createNew", name: worktreeName(req.prompt) } : null,
        operationId,
        accountId: null,
      });
      if (r.state === "rejected") {
        // a refusal is final: the next try is a new launch
        ids.delete(key);
        throw new Error(r.detail || "Mast did not start that chat.");
      }
      ids.delete(key);
      return { chatId: r.chatId };
    },
    setItemDone: notYet,
    addChildItem: notYet,
    renameItem: notYet,
    archiveChat: notYet,
  };
}
/** The API with its writes adapted. It is the same object, not a copy: views compare transport.api with engineApi to know they run on the real bridge. The mock brings its own actions. */
export function withActions(api: MastApi, items: () => Item[]): MastApi {
  if (!api.actions) api.actions = bridgeActions(api as BridgeWrites, items);
  return api;
}
