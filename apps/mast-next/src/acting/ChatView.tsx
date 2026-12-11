import type { Attachment } from "../api/actions";
import { useState } from "react";
import { useRecovery } from "../api/useRecovery";
import { nextApi } from "../api/engine";
import { useDomain } from "../api/domain";
import { tabs } from "../concepts/next/tabs";
import { Composer } from "./Composer";
import { DecisionActions } from "./DecisionActions";
import { InterruptedNote } from "./interrupted";
import { ItemActions } from "./ItemActions";
import { Transcript } from "../concepts/next/chatpane";
import { useTranscript } from "./useTranscript";
import { NewChatOnPlan } from "../concepts/next/proj/Planning";
import { QueuePanel } from "./QueuePanel";
import { TicketChoice } from "./TicketChoice";
import "./live.css";

const STATE: Record<string, string> = {
  working: "working",
  waiting: "waiting on you",
  needs: "needs you",
  idle: "idle",
  error: "stopped with an error",
};

/** A chat of Mast Next's own store: who it is, what it is for, what it waits on, its conversation, the queue and message box. */
export function ChatView({ id }: { id: string }) {
  const [queueDraft, setQueueDraft] = useState<{ text: string; attachments: Attachment[]; sequence: number } | null>(null);
  const [editLast, setEditLast] = useState(0);
  const w = useDomain();
  const convo = useTranscript(id);
  const chat = w.core.global.chats.find((c) => c.id === id);
  const recovery = useRecovery(!chat, w.core.global.revision);
  const archived = (recovery.data?.archivedChats ?? []).find((c) => c.id === id);
  if (!chat && !recovery.ready) return <div className="mn-empty" role="status">Loading chat…</div>;
  if (!chat && recovery.error) return <div className="mn-empty" role="alert">{recovery.error}</div>;
  if (!chat && archived) return <div className="mn-empty" data-testid="chat-archived">Archived <button onClick={() => void nextApi.itemAction({ type: "restoreArchivedChat", chatId: id, operationId: crypto.randomUUID() })}>Restore</button></div>;
  if (!chat)
    return (
      <div className="mn-empty" data-testid="chat-missing">
        This chat is no longer available.
      </div>
    );
  const snap = chat.projectId ? w.core.projects[chat.projectId] : undefined;
  const ticket = snap?.tickets.find((t) => t.id === chat.ticketId);
  const asks = (snap?.asks ?? []).filter((a) => !a.resolution && (a.id === chat.waitingOnAskId || a.ownerChatId === chat.id));
  const exec = snap?.nodeExecutions.find((e) => e.chat?.chatId === chat.id);
  const run = snap?.runs.find((r) => r.id === exec?.runId);
  const line = [exec?.state === "stopped" ? "Stopped by you" : (STATE[chat.state] ?? chat.state), chat.role, chat.model, chat.harness].filter(Boolean).join(" · ");
  return (
    <section className="mn-agentchat mn-live-chat" data-testid={`chat-${id}`} data-chat={id}>
      <header className="mn-chath">
        <i className={`mn-sd mn-sd-${chat.state === "working" ? "working" : chat.state === "idle" ? "idle" : "waiting"}`} />
        <b>{chat.name}</b>
        <span className="mut" data-testid="chat-line">
          {line}
        </span>
        <span className="grow" />
        {chat.projectId && w.standIn.planners[chat.projectId]?.chatId === id && <NewChatOnPlan pid={chat.projectId} />}
        <ItemActions chatId={id} itemId={chat.ticketId ?? undefined} projectId={chat.projectId ?? undefined} />
      </header>
      <InterruptedNote chatId={id} />
      <div className="mn-live-links-row">
        {snap && (
          <span>
            Project{" "}
            <button className="mn-link" onClick={() => tabs.open(`project:${snap.project.id}`)}>
              {snap.project.name}
            </button>
          </span>
        )}
        {ticket && <span data-testid="chat-ticket">Ticket {ticket.title}</span>}
        {ticket && chat.projectId && <TicketChoice projectId={chat.projectId} ticketId={ticket.id} />}
        {run && exec && (
          <span data-testid="chat-step">
            Step {exec.nodeId} · {exec.state === "stopped" ? "Stopped" : exec.state}
          </span>
        )}
      </div>
      {asks.length > 0 && (
        <div className="mn-pending" data-testid="pending-asks">
          {asks.map((a) => (
            <section key={a.id} className="mn-pending-card" data-testid={`pending-${a.id}`}>
              <b>{a.title}</b>
              <div className="mn-pending-actions">
                <DecisionActions askId={a.id} linkClass="btn sm primary" />
                <button className="mn-link" onClick={() => tabs.open(`evidence:${a.id}`)}>
                  Evidence
                </button>
              </div>
            </section>
          ))}
        </div>
      )}
      {convo.error && (
        <p className="mut mn-live-note" data-testid="chat-transcript-error">
          {convo.error}
        </p>
      )}
      <Transcript msgs={convo.msgs} chatId={id} empty={convo.ready ? "No messages yet." : "Loading the conversation…"} />
      <QueuePanel chatId={id} editLast={editLast} useDraft={(text, attachments) => setQueueDraft((draft) => ({ text, attachments, sequence: (draft?.sequence ?? 0) + 1 }))} />
      <Composer chat={{ id, status: chat.state } as never} onEditLastQueued={() => setEditLast((value) => value + 1)} queueDraft={queueDraft} />
    </section>
  );
}
