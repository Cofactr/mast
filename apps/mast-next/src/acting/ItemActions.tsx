import { useEffect, useRef, useState } from "react";
import { useActions } from "../api/actions";
import { useBridge } from "../api/bridge";
import { useDomain } from "../api/domain";
import { nextApi } from "../api/engine";
import { useEscapeLayer } from "../escape";
import type { ActionResult } from "../api/actions";
import { ActionUnavailable, RunLine, useRun } from "./act";
import { startChat } from "./StartChat";
import { tabs } from "../concepts/next/tabs";
import "./act.css";

const DONE = /done|complete|merged|closed|shipped|cancel/i;
type Mode = "menu" | "rename" | "rename-chat" | "child";
type ItemGateway = {
  setTicketStatus(ticketId: string, status: "queued" | "done", operationId: string): Promise<ActionResult>;
  renameTicket(ticketId: string, title: string, operationId: string): Promise<ActionResult>;
  addTicket(input: { projectId: string; title: string; ticketId: string; createdAt: string }, operationId: string): Promise<ActionResult>;
  renameChat(chatId: string, name: string, operationId: string): Promise<ActionResult>;
  deleteChat(chatId: string, operationId: string): Promise<ActionResult>;
  archiveChat(chatId: string, operationId: string): Promise<ActionResult>;
  setTicketArchived(ticketId: string, archived: boolean, operationId: string): Promise<ActionResult>;
  deleteTicket(ticketId: string, operationId: string): Promise<ActionResult>;
  renameProject(projectId: string, name: string, operationId: string): Promise<ActionResult>;
  deleteProject(projectId: string, operationId: string): Promise<ActionResult>;
  setProjectArchived(projectId: string, archived: boolean, operationId: string): Promise<ActionResult>;
  duplicateProject(projectId: string, duplicateId: string, operationId: string): Promise<ActionResult>;
};
const itemGateway: ItemGateway = {
  setTicketStatus: (ticketId, status, operationId) => nextApi.itemAction({ type: "setTicketStatus", ticketId, status, operationId }),
  renameTicket: (ticketId, title, operationId) => nextApi.itemAction({ type: "renameTicket", ticketId, title, operationId }),
  addTicket: ({ projectId, title, ticketId, createdAt }, operationId) =>
    nextApi.itemAction({
      type: "addTicket",
      operationId,
      dependencies: [],
      ticket: {
        id: ticketId,
        projectId,
        title,
        nodeId: null,
        group: "queued",
        status: "queued",
        createdAt,
        updatedAt: createdAt,
        flags: [],
        pullRequest: null,
        sideGate: null,
      },
    }),
  setTicketArchived: (ticketId, archived, operationId) => nextApi.itemAction({ type: "setTicketArchived", ticketId, archived, operationId }),
  deleteTicket: (ticketId, operationId) => nextApi.itemAction({ type: "deleteTicket", ticketId, operationId }),
  renameChat: (chatId, name, operationId) => nextApi.itemAction({ type: "renameChat", chatId, name, operationId }),
  deleteChat: (chatId, operationId) => nextApi.itemAction({ type: "deleteChat", chatId, operationId }),
  archiveChat: (chatId, operationId) => nextApi.itemAction({ type: "archiveChat", chatId, operationId }),
  renameProject: (projectId, name, operationId) => nextApi.itemAction({ type: "renameProject", projectId, name, operationId }),
  duplicateProject: (projectId, duplicateId, operationId) => nextApi.itemAction({ type: "duplicateProject", projectId, duplicateId, operationId }),
  setProjectArchived: (projectId, archived, operationId) => nextApi.itemAction({ type: "setProjectArchived", projectId, archived, operationId }),
  deleteProject: (projectId, operationId) => nextApi.itemAction({ type: "deleteProject", projectId, operationId }),
};
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * The actions menu of an item, a project or a chat: start a chat, mark done or active, add a child, rename, archive the chat. It opens
 * with one line saying why nothing can be changed when the view has no actions. Destructive actions take two presses.
 */
export function ItemActions({
  itemId,
  ticketId,
  projectId,
  chatId,
  label,
}: {
  itemId?: string;
  ticketId?: string;
  projectId?: string;
  chatId?: string;
  label?: string;
}) {
  const { snapshot } = useBridge();
  const domain = useDomain();
  const { api } = useActions();
  const walkthrough = import.meta.env.VITE_MAST_API === "mock";
  const storedChat = chatId ? domain.core.global.chats.find((c) => c.id === chatId) : undefined;
  const chat = storedChat
    ? { id: storedChat.id, title: storedChat.name }
    : chatId
      ? snapshot.chats.find((c) => c.id === chatId)
      : undefined;
  const iid = ticketId ?? itemId ?? storedChat?.ticketId ?? snapshot.items.find((i) => chatId && i.chatIds.includes(chatId))?.id;
  const storedItem = iid
    ? Object.values(domain.core.projects)
        .flatMap((p) => p.tickets)
        .find((t) => t.id === iid)
    : undefined;
  const item = storedItem ?? (iid ? snapshot.items.find((i) => i.id === iid) : undefined);
  const project =
    projectId &&
    (domain.core.global.map.projects.some((p) => p.project.id === projectId) || snapshot.projects.some((p) => p.id === projectId))
      ? projectId
      : undefined;
  const [shown, setShown] = useState(false);
  const [mode, setMode] = useState<Mode>("menu");
  const [text, setText] = useState("");
  const run = useRun(3000);
  // set when Mast asked for a confirmation: the next press of that same button goes ahead
  const [ask, setAsk] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const attempts = useRef(new Map<string, { operationId: string; createdAt: string }>());
  const invoke = async (key: string, action: (attempt: { operationId: string; createdAt: string }) => Promise<ActionResult>) => {
    const attempt = attempts.current.get(key) ?? { operationId: newId(), createdAt: new Date().toISOString() };
    attempts.current.set(key, attempt);
    const result = await action(attempt);
    if (result.status === "done") attempts.current.delete(key);
    return result;
  };
  useEscapeLayer(() => close(), shown);
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && close();
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [shown]); // eslint-disable-line
  const close = () => {
    setShown(false);
    setMode("menu");
    setText("");
    setAsk(null);
  };
  if (!item && !project && !chat) return null;
  const projectOnly = project && !item && !chat ? project : undefined;
  const projectName = domain.core.global.map.projects.find((entry) => entry.project.id === projectOnly)?.project.name ?? "";
  const archived = !!storedItem && (domain.core.projects[storedItem.projectId]?.archivedTickets ?? []).includes(storedItem.id);
  const refreshProject = () => { if (storedItem?.projectId) window.dispatchEvent(new CustomEvent("mast-next-workflow-changed", { detail: storedItem.projectId })); };
  const done = item ? DONE.test(item.status) : false;
  const target = item ? ({ kind: "item", id: item.id } as const) : project ? ({ kind: "project", id: project } as const) : null;
  const name = item?.title ?? chat?.title ?? "";
  /** Run an action. When Mast asks for confirmation the button changes to "Press again…" for five seconds; pressing it sends the same action again. */
  const doIt = async (key: string, fn: () => Promise<ActionResult>, text: string) => {
    const r = await run.go(fn, (x) => (x.status === "done" ? text : ""));
    if (!r.ok) return;
    if (r.value.status === "confirmationRequired") {
      run.reset();
      setAsk(key);
      setTimeout(() => setAsk((cur) => (cur === key ? null : cur)), 5000);
    } else close();
  };
  return (
    <div className="mn-iactions" ref={box} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        className="mn-more"
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-label={label ?? `Actions for ${name || "this project"}`}
        data-testid={`actions-btn-${iid ?? chatId ?? projectId}`}
        onClick={() => setShown(!shown)}
      >
        ⋯
      </button>
      {shown && (
        <div className="mn-imenu" role="menu" data-testid="item-menu" aria-label="Actions">
          {!api ? (
            <ActionUnavailable />
          ) : mode === "menu" ? (
            <>
              {target && (
                <button
                  role="menuitem"
                  data-testid="act-start-chat"
                  onClick={() => {
                    if (storedItem && api) {
                      void run.go(async () => {
                        const config = storedItem.chatConfig;
                        const result = await api.startChat({ target, prompt: "", config: { harness: config?.harness ?? "", model: config?.model ?? null, reasoning: config?.reasoning ?? null, modelOptions: {} }, worktree: "new" });
                        tabs.open(`chat:${result.chatId}`);
                        close();
                        return result;
                      }, "Started.");
                    } else { close(); startChat.open(target); }
                  }}
                >
                  {storedItem ? "Start" : "Start a chat"}
                </button>
              )}
              {storedItem && target && <button role="menuitem" onClick={() => { close(); startChat.open(target); }}>Start with instructions…</button>}
              {item && (
                <button
                  role="menuitem"
                  data-testid="act-done"
                  onClick={() =>
                    void doIt(
                      "done",
                      () =>
                        walkthrough
                          ? api.setItemDone(item.id, !done)
                          : invoke(`status:${item.id}:${!done}`, ({ operationId }) =>
                              itemGateway.setTicketStatus(item.id, done ? "queued" : "done", operationId),
                            ),
                      done ? "Marked active." : "Marked done.",
                    )
                  }
                >
                  {ask === "done" ? "Open requests; confirm" : done ? "Mark active" : "Mark done"}
                </button>
              )}
              {target && (
                <button role="menuitem" data-testid="act-child" onClick={() => setMode("child")}>
                  Add ticket
                </button>
              )}
              {(item || (projectOnly && !walkthrough)) && (
                <button
                  role="menuitem"
                  data-testid="act-rename"
                  onClick={() => {
                    setText(item?.title ?? projectName);
                    setMode("rename");
                  }}
                >
                  Rename
                </button>
              )}
              {storedItem && !walkthrough && <>
                <button role="menuitem" data-testid="act-archive-ticket" onClick={() => void doIt("archive-ticket", async () => {
                  const result = await invoke(`archive-ticket:${storedItem.id}:${!archived}`, ({ operationId }) => itemGateway.setTicketArchived(storedItem.id, !archived, operationId));
                  if (result.status === "done") refreshProject();
                  return result;
                }, archived ? "Ticket restored." : "Ticket archived.")}>{archived ? "Unarchive ticket" : "Archive ticket"}</button>
                <button role="menuitem" data-testid="act-delete-ticket" onClick={() => void doIt("delete-ticket", async () => {
                  const result = await invoke(`delete-ticket:${storedItem.id}`, ({ operationId }) => itemGateway.deleteTicket(storedItem.id, operationId));
                  if (result.status === "done") { refreshProject(); window.dispatchEvent(new CustomEvent("mast-ticket-deleted", { detail: { id: storedItem.id, name: storedItem.title, projectId: storedItem.projectId } })); }
                  return result;
                }, "Ticket deleted.")}>{ask === "delete-ticket" ? "Press again to delete ticket" : "Delete ticket"}</button>
              </>}
              {projectOnly && !walkthrough && <button role="menuitem" data-testid="act-duplicate-project" title="Copies settings and workflow, using the same folder; tickets and runs are not copied." onClick={() => void doIt("duplicate-project", async () => {
                const result = await invoke(`duplicate-project:${projectOnly}`, ({ operationId }) => itemGateway.duplicateProject(projectOnly, operationId, operationId));
                return result;
              }, "Project settings copied; the folder is shared and tickets and runs are not copied.")}>Duplicate project settings</button>}
              {projectOnly && !walkthrough && <button role="menuitem" data-testid="act-archive-project" onClick={() => void doIt("archive-project", async () => {
                const result = await invoke(`archive-project:${projectOnly}`, ({ operationId }) => itemGateway.setProjectArchived(projectOnly, true, operationId));
                if (result.status === "done") { tabs.unpin(`project:${projectOnly}`); tabs.close(`project:${projectOnly}`); tabs.open("map"); }
                return result;
              }, "Project archived.")}>Archive project</button>}
              {projectOnly && !walkthrough && <button role="menuitem" data-testid="act-delete-project" onClick={() => void doIt("delete-project", async () => {
                const result = await invoke(`delete-project:${projectOnly}`, ({ operationId }) => itemGateway.deleteProject(projectOnly, operationId));
                if (result.status === "done") { window.dispatchEvent(new CustomEvent("mast-project-deleted", { detail: { id: projectOnly, name: projectName } })); tabs.unpin(`project:${projectOnly}`); tabs.close(`project:${projectOnly}`); tabs.open("map"); }
                return result;
              }, "Project deleted.")}>{ask === "delete-project" ? "Press again to delete project" : "Delete project"}</button>}
              {storedChat && !walkthrough && <>
                <button role="menuitem" data-testid="act-archived-chats" onClick={() => { close(); window.dispatchEvent(new Event("mast-open-archived-chats")); }}>Archived chats</button>
                <button role="menuitem" data-testid="act-rename-chat" onClick={() => { setText(storedChat.name); setMode("rename-chat"); }}>Rename chat</button>
                <button role="menuitem" data-testid="act-delete-chat" onClick={() => void doIt("delete-chat", async () => {
                  const result = await invoke(`delete-chat:${storedChat.id}`, ({ operationId }) => itemGateway.deleteChat(storedChat.id, operationId));
                  if (result.status === "done") window.dispatchEvent(new CustomEvent("mast-chat-deleted", { detail: { id: storedChat.id, name: storedChat.name } }));
                  return result;
                }, "Chat deleted.")}>{ask === "delete-chat" ? "Delete local record" : "Delete chat"}</button>
              </>}
              {chat && (
                <button
                  role="menuitem"
                  data-testid="act-archive"
                  onClick={() =>
                    void doIt(
                      "archive",
                      () =>
                        walkthrough
                          ? api.archiveChat(chat.id)
                          : invoke(`archive:${chat.id}`, ({ operationId }) => itemGateway.archiveChat(chat.id, operationId)),
                      "Archived.",
                    )
                  }
                >
                  {ask === "archive" ? "Press again to archive" : "Archive chat"}
                </button>
              )}
            </>
          ) : (
            <form
              data-testid={`act-form-${mode}`}
              onSubmit={(e) => {
                e.preventDefault();
                const t = text.trim();
                if (!t) return;
                if (mode === "rename-chat" && storedChat) {
                  void doIt("rename-chat", () => invoke(`rename-chat:${storedChat.id}:${t}`, ({ operationId }) => itemGateway.renameChat(storedChat.id, t, operationId)), "Renamed.");
                  return;
                }
                if (!target) return;
                if (mode === "rename" && projectOnly && !walkthrough)
                  void doIt("rename", () => invoke(`rename-project:${projectOnly}:${t}`, ({ operationId }) => itemGateway.renameProject(projectOnly, t, operationId)), "Renamed.");
                else if (mode === "rename" && item)
                  void doIt(
                    "rename",
                    () =>
                      walkthrough
                        ? api.renameItem(item.id, t)
                        : invoke(`rename:${item.id}:${t}`, ({ operationId }) => itemGateway.renameTicket(item.id, t, operationId)).then((result) => {
                            if (result.status === "done" && storedItem?.projectId) window.dispatchEvent(new CustomEvent("mast-next-workflow-changed", { detail: storedItem.projectId }));
                            return result;
                          }),
                    "Renamed.",
                  );
                else {
                  if (walkthrough) {
                    void doIt("child", () => api.addChildItem(target, t), "Added.");
                    return;
                  }
                  const owner = storedItem?.projectId ?? project;
                  if (!owner) return;
                  void doIt(
                    "child",
                    () =>
                      invoke(`add:${owner}:${t}`, ({ operationId, createdAt }) =>
                        itemGateway.addTicket({ projectId: owner, title: t, ticketId: `ticket-${operationId}`, createdAt }, operationId),
                      ),
                    "Added.",
                  );
                }
              }}
            >
              <input
                autoFocus
                aria-label={mode !== "child" ? "New name" : "Title of the new item"}
                data-testid="act-input"
                placeholder={mode !== "child" ? "New name" : "Title"}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button className="btn sm primary" data-testid="act-submit" disabled={!text.trim() || run.run.t === "sending"}>
                {mode !== "child" ? "Rename" : "Add"}
              </button>
            </form>
          )}
          <RunLine run={run.run} testid="act-status" />
        </div>
      )}
      {!shown && run.run.t === "done" && <RunLine run={run.run} testid="act-done-line" />}
    </div>
  );
}
