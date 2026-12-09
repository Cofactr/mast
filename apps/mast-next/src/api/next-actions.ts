import type { ActionsApi } from "./actions.ts";
import type { Domain } from "./domain.ts";
import type { NextCommand, NextCommandResult } from "./engine.ts";
import type { HarnessCatalogEntry, InterruptedRun as BridgeInterruptedRun, ModelCatalogEntry } from "./generated/bridge/commands";

/** The agent and model lists the runtime offers. */
export interface Catalog {
  projectWorkflow?(projectId: string): Promise<{ effectiveVersionId: string } | null>;
  listHarnesses(): Promise<HarnessCatalogEntry[]>;
  listModels(harness: string): Promise<ModelCatalogEntry[]>;
  /** Runs a restart cut off. */
  interruptedRuns?(): Promise<BridgeInterruptedRun[]>;
}

/** What this build of Mast Next cannot do yet, said the same way everywhere. */
export const NOT_YET = "Not available in Mast Next yet.";
const no = () => Promise.reject(new Error(NOT_YET));
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * The actions Mast Next's own store backs today, through `nextApi.command`: send a message, interrupt a chat and start a run. Everything
 * else says "Not available in Mast Next yet" instead of calling an endpoint that is gone: retrying a turn, answering an agent's question,
 * interrupted runs and the item menu. Answering an ask goes through the domain.
 */
export function nextActions(
  command: (c: NextCommand) => Promise<NextCommandResult>,
  core: () => Domain["core"],
  catalog?: Catalog,
): ActionsApi {
  const ops = new Map<string, string>();
  /** One operation id per action and arguments until it succeeds, so a retry is the same command. */
  const once = async (key: string, make: (operationId: string) => NextCommand): Promise<NextCommandResult> => {
    const operationId = ops.get(key) ?? newId();
    ops.set(key, operationId);
    const r = await command(make(operationId));
    if (r.status === "done") ops.delete(key);
    return r;
  };
  return {
    sendMessage: async (chatId, text, attachments = []) => {
      const imageIds = JSON.stringify(attachments.map(({ uploadId, fileName, data }) => [uploadId, fileName, data.length]));
      await once(`send\n${chatId}\n${text}\n${imageIds}`, (operationId) => ({
        type: "sendMessage",
        input: { chatId, text, operationId, attachments },
      }));
      return { status: "sent" };
    },
    stopChat: async (chatId) => {
      const r = await once(`stop\n${chatId}`, (operationId) => ({ type: "interrupt", input: { chatId, operationId } }));
      return { status: r.status === "done" ? "stopped" : "confirmationRequired" };
    },
    startChat: async (req) => {
      const projectId =
        req.target.kind === "project"
          ? req.target.id
          : (Object.values(core().projects).find((p) => p.tickets.some((t) => t.id === req.target.id))?.project.id ?? null);
      const snap = projectId ? core().projects[projectId] : undefined;
      const version = snap?.workflowVersions.find((v) => v.workflowId === snap.project.workflowId) ?? snap?.workflowVersions[0];
      if (!snap) throw new Error("This project has no workflow to run.");
      const selected = catalog?.projectWorkflow ? await catalog.projectWorkflow(snap.project.id) : undefined;
      if (selected === null || (!selected && !version)) throw new Error("Attach a workflow to this project before starting a run.");
      const id = `run-${newId()}`;
      const title = req.prompt.split("\n")[0].slice(0, 80);
      await once(`run\n${req.target.id}\n${req.prompt}`, (operationId) => ({
        type: "startRun",
        input: {
          run: {
            id,
            projectId: snap.project.id,
            ticketId: req.target.kind === "item" ? req.target.id : null,
            workflowVersionId: selected?.effectiveVersionId ?? version!.id,
            title,
            state: "queued",
            currentNode: null,
            cwd: null,
            parentRunId: null,
            parentExecutionId: null,
            generation: 0,
            loopCounts: {},
            startedAt: null,
            elapsedMs: null,
            panels: [],
          },
          operationId,
          // the agent, model and reasoning picked in the dialog apply to the run
          config: {
            harness: req.config.harness || null,
            model: req.config.model,
            reasoning: req.config.reasoning,
            modelOptions: req.config.modelOptions,
          },
        },
      }));
      return { chatId: id };
    },
    startSideChat: async (req) => {
      const r = await once(`side\n${req.projectId}\n${req.plannerChatId}\n${req.prompt}\n${req.harness}\n${req.model}`, (operationId) => ({
        type: "startSideChat",
        input: { projectId: req.projectId, plannerChatId: req.plannerChatId, prompt: req.prompt, harness: req.harness, model: req.model, operationId },
      }));
      const chatId = (r as { chatId?: string }).chatId;
      if (!chatId) throw new Error("Mast Next did not say which chat it opened.");
      return { chatId };
    },
    // the runtime's own lists
    harnesses: async () =>
      catalog
        ? (await catalog.listHarnesses()).filter((h) => h.installed && h.enabled !== false).map((h) => ({ id: h.id, label: h.name }))
        : [],
    models: async (harness) =>
      catalog
        ? (await catalog.listModels(harness)).map((m) => ({
            id: m.id,
            label: m.label,
            reasoningLevels: m.reasoningLevels,
            options: m.options.map((o) => ({ id: o.id, label: o.label, choices: o.choices, defaultChoice: o.defaultChoice })),
          }))
        : [],
    answerInput: async (chatId, requestId, answers) => {
      await once(`input\n${chatId}\n${requestId}\n${JSON.stringify(answers)}`, (operationId) => ({
        type: "respondToInput",
        input: { chatId, requestId, answers, operationId },
      }));
      return { status: "sent" };
    },
    retryTurn: async (chatId, errorEntryId) => {
      const r = await once(`retry\n${chatId}\n${errorEntryId}`, (operationId) => ({
        type: "retryErroredTurn",
        input: { chatId, errorEntryId, operationId },
      }));
      return { retried: r.status === "done" };
    },
    interruptedRuns: async () =>
      ((await catalog?.interruptedRuns?.()) ?? []).map((r) => ({
        chatId: r.chatId,
        interruptedAtMs: r.interruptedAtMs,
        outcome: r.outcome === "resumed" || r.outcome === "exhausted" ? r.outcome : "stale",
      })),
    resumeRun: async (chatId) => {
      const r = await once(`resume\n${chatId}`, (operationId) => ({ type: "resumeInterruptedRun", input: { chatId, operationId } }));
      return { resumed: r.status === "done" };
    },
    dismissRun: async (chatId) => {
      await once(`dismiss\n${chatId}`, (operationId) => ({ type: "dismissInterruptedRun", input: { chatId, operationId } }));
    },
    setItemDone: no,
    addChildItem: no,
    renameItem: no,
    archiveChat: no,
  };
}
