import type { ActionsApi } from "./actions.ts";
import type { Domain } from "./domain.ts";
import type { NextCommand, NextCommandResult } from "./engine.ts";

/** What this build of Mast Next cannot do yet, said the same way everywhere. */
export const NOT_YET = "Not available in Mast Next yet.";
const no = () => Promise.reject(new Error(NOT_YET));
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * The actions Mast Next's own store backs today, through `nextApi.command`: send a message, interrupt a chat and start a run. Everything
 * else says "Not available in Mast Next yet" instead of calling an endpoint that is gone: retrying a turn, answering an agent's question,
 * interrupted runs, the item menu, images on a message. Answering an ask goes through the domain.
 */
export function nextActions(command: (c: NextCommand) => Promise<NextCommandResult>, core: () => Domain["core"]): ActionsApi {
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
      if (attachments.length) throw new Error("Images can’t be sent in Mast Next yet.");
      await once(`send\n${chatId}\n${text}`, (operationId) => ({ type: "sendMessage", input: { chatId, text, operationId } }));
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
      if (!snap || !version) throw new Error("This project has no workflow to run.");
      const id = `run-${newId()}`;
      const title = req.prompt.split("\n")[0].slice(0, 80);
      await once(`run\n${req.target.id}\n${req.prompt}`, (operationId) => ({
        type: "startRun",
        input: {
          run: {
            id,
            projectId: snap.project.id,
            ticketId: req.target.kind === "item" ? req.target.id : null,
            workflowVersionId: version.id,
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
        },
      }));
      return { chatId: id };
    },
    // the store has no agent or model catalogue for a run yet
    harnesses: async () => [],
    models: async () => [],
    answerInput: no,
    retryTurn: no,
    interruptedRuns: async () => [],
    resumeRun: no,
    dismissRun: no,
    setItemDone: no,
    addChildItem: no,
    renameItem: no,
    archiveChat: no,
  };
}
