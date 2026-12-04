import type { Chat, Item } from "./contract";
import type { ActionsApi, HarnessOption, ModelChoice } from "./actions";

export const MOCK_HARNESSES: HarnessOption[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
];
const LEVELS = ["low", "medium", "high", "xhigh"];
export const MOCK_MODELS: Record<string, ModelChoice[]> = {
  "claude-code": [
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", reasoningLevels: LEVELS, options: [] },
    {
      id: "claude-opus-5-5",
      label: "Opus 5.5",
      reasoningLevels: LEVELS,
      options: [
        {
          id: "context",
          label: "Context",
          choices: [
            { id: "200k", label: "200k" },
            { id: "1m", label: "1M" },
          ],
          defaultChoice: "200k",
        },
      ],
    },
  ],
  codex: [{ id: "terra", label: "Terra", reasoningLevels: ["medium", "high"], options: [] }],
};

/** What the mock bridge lets its actions change. */
export interface MockHost {
  chats(): Chat[];
  items(): Item[];
  setChats(next: Chat[]): void;
  setItems(next: Item[]): void;
  /** Add a message to a chat's transcript. `queued` messages are read after the current turn. */
  say(chatId: string, role: "user" | "assistant", text: string, status?: "queued" | "done"): string;
  /** The agent asks a question: an unresolved input part with a request id. */
  ask(chatId: string, requestId: string, questions: Record<string, unknown>[]): void;
  /** The turn ends in an error. */
  fail(chatId: string, message: string): string;
  /** Mark that prompt resolved. False when no such open prompt exists. */
  resolveInput(chatId: string, requestId: string): boolean;
  settle(chatId: string, messageId: string): void;
  /** Put a message in the chat's queue, behind its running turn. */
  enqueue(chatId: string, text: string, attachments: number): void;
  /** Whether the item has requests waiting on someone. */
  hasOpenRequests(itemId: string): boolean;
  changed(): void;
}
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const busy = (c: Chat) => /work|run/i.test(c.status);
let seq = 0;
const asked = new Map<string, number>();
const lastError = new Map<string, string>();
const gone = new Set<string>();
/** The first call of a risky action asks; the same call again within five seconds goes ahead. */
const confirmed = (key: string) => {
  const first = asked.get(key);
  if (first === undefined || Date.now() - first > 5000) {
    asked.set(key, Date.now());
    return false;
  }
  asked.delete(key);
  return true;
};

/** The mock's actions: they change the mock's own state and tell subscribers, like the bridge will. A prompt or title starting "fail" is refused, for the failure paths. */
export function createMockActions(host: MockHost): ActionsApi {
  const chatOf = (id: string) => {
    const c = host.chats().find((x) => x.id === id);
    if (!c) throw new Error("This chat is no longer available.");
    return c;
  };
  const update = (id: string, patch: Partial<Item>) => {
    host.setItems(host.items().map((i) => (i.id === id ? { ...i, ...patch } : i)));
    host.changed();
  };
  return {
    harnesses: async () => MOCK_HARNESSES,
    models: async (harness) => MOCK_MODELS[harness] ?? [],
    sendMessage: async (chatId, text, attachments = []) => {
      await wait();
      const c = chatOf(chatId);
      if (/^fail/i.test(text)) throw new Error("Mast could not send that. Try again.");
      const queued = busy(c);
      const shown = [text, ...attachments.map((a) => `[Image: ${a.fileName}]`)].filter(Boolean).join("\n");
      // a busy agent reads it after its turn: it waits in the queue, not in the transcript
      if (queued) host.enqueue(chatId, shown, attachments.length);
      else {
        host.say(chatId, "user", shown, "done");
        setTimeout(() => host.say(chatId, "assistant", "Got it. I’ll pick that up."), 400);
      }
      return { status: queued ? "queued" : "sent" };
    },
    answerInput: async (chatId, requestId, answers) => {
      await wait();
      chatOf(chatId);
      if (answers.some((a) => a.labels.some((l) => /^fail/i.test(l)))) throw new Error("Mast could not send that answer. Try again.");
      if (!host.resolveInput(chatId, requestId)) throw new Error("The question changed. Review it again.");
      setTimeout(() => host.say(chatId, "assistant", "Thanks. Carrying on with that."), 400);
      return { status: "sent" };
    },
    interruptedRuns: async () => {
      await wait(60);
      // two chats that work on items were cut off by a restart: one ran out of attempts, one is old
      const cut = host
        .chats()
        .slice(0, 2)
        .filter((c) => !gone.has(c.id));
      return cut.map((c, i) => ({
        chatId: c.id,
        interruptedAtMs: Date.now() - (i + 1) * 3_600_000,
        outcome: i === 0 ? ("exhausted" as const) : ("stale" as const),
      }));
    },
    resumeRun: async (chatId) => {
      await wait();
      const c = chatOf(chatId);
      if (/final/i.test(c.title)) return { resumed: false };
      gone.add(chatId);
      host.setChats(host.chats().map((x) => (x.id === chatId ? { ...x, status: "working", isActive: true } : x)));
      host.changed();
      return { resumed: true };
    },
    dismissRun: async (chatId) => {
      await wait();
      gone.add(chatId);
      host.changed();
    },
    retryTurn: async (chatId, errorEntryId) => {
      await wait();
      const c = chatOf(chatId);
      if (lastError.get(chatId) !== errorEntryId || /final/i.test(c.title)) return { retried: false };
      host.setChats(host.chats().map((x) => (x.id === c.id ? { ...x, status: "working", isActive: true } : x)));
      host.say(chatId, "assistant", "Trying that turn again.");
      host.changed();
      return { retried: true };
    },
    stopChat: async (chatId) => {
      await wait();
      const c = chatOf(chatId);
      const first = asked.get(chatId);
      if (first === undefined || Date.now() - first > 5000) {
        asked.set(chatId, Date.now());
        return { status: "confirmationRequired" };
      }
      asked.delete(chatId);
      host.setChats(host.chats().map((x) => (x.id === c.id ? { ...x, status: "idle", isActive: false } : x)));
      host.changed();
      return { status: "stopped" };
    },
    startChat: async (req) => {
      await wait(250);
      if (/^fail/i.test(req.prompt)) throw new Error("Mast could not start that chat. Try again.");
      const id = `new-chat-${++seq}`;
      const title = req.prompt.replace(/\s+/g, " ").trim().slice(0, 48) || "New chat";
      const chat: Chat = {
        id,
        title,
        displayTitle: title,
        status: "working",
        model: req.config.model,
        harness: req.config.harness,
        parentId: null,
        lastActivityAt: Date.now(),
        isActive: true,
        deepLink: `mast://open/chat/${id}`,
      };
      host.setChats([...host.chats(), chat]);
      if (req.target.kind === "item")
        host.setItems(host.items().map((i) => (i.id === req.target.id ? { ...i, chatIds: [...i.chatIds, id] } : i)));
      host.say(id, "user", req.prompt, "done");
      if (/^crash/i.test(req.prompt)) {
        setTimeout(() => {
          host.setChats(host.chats().map((c) => (c.id === id ? { ...c, status: "error", isActive: false } : c)));
          lastError.set(id, host.fail(id, "The agent stopped: the connection was reset."));
          host.changed();
        }, 300);
      } else
        setTimeout(
          () =>
            host.ask(id, `req-${id}`, [
              {
                id: "queue",
                header: "Queue",
                question: "Which printer queue should I check?",
                options: ["Dock printer", "Office printer"],
                multiSelect: false,
                allowCustom: true,
              },
            ]),
          300,
        );
      host.changed();
      return { chatId: id };
    },
    setItemDone: async (itemId, done) => {
      await wait();
      if (done && host.hasOpenRequests(itemId) && !confirmed(`done:${itemId}`)) return { status: "confirmationRequired" };
      update(itemId, { status: done ? "done" : "active", statusLabel: done ? "Done" : "Active", completedAt: done ? Date.now() : null });
      return { status: "done" };
    },
    addChildItem: async (parent, title) => {
      await wait();
      if (/^fail/i.test(title)) throw new Error("Mast could not add that. Try again.");
      const base = host.items().find((i) => i.id === parent.id);
      const id = `new-item-${++seq}`;
      const item: Item = {
        id,
        spaceId: base?.spaceId ?? "",
        projectId: parent.kind === "project" ? parent.id : (base?.projectId ?? null),
        parentId: parent.kind === "item" ? parent.id : null,
        depth: (base?.depth ?? -1) + 1,
        isProject: false,
        completedAt: null,
        createdAt: Date.now(),
        title,
        status: "todo",
        statusLabel: "Not started",
        externalReferences: [],
        chatIds: [],
        itemUrl: null,
        itemRef: null,
        workflowStep: null,
      };
      host.setItems([...host.items(), item]);
      host.changed();
      return { status: "done", itemId: id };
    },
    renameItem: async (itemId, title) => {
      await wait();
      if (/^fail/i.test(title)) throw new Error("Mast could not rename that. Try again.");
      update(itemId, { title });
      return { status: "done" };
    },
    archiveChat: async (chatId) => {
      await wait();
      chatOf(chatId);
      if (!confirmed(`archive:${chatId}`)) return { status: "confirmationRequired" };
      host.setChats(host.chats().filter((c) => c.id !== chatId));
      host.setItems(host.items().map((i) => ({ ...i, chatIds: i.chatIds.filter((x) => x !== chatId) })));
      host.changed();
      return { status: "done" };
    },
  };
}
