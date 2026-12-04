import type { Decision } from "../api/contract";
import { clipWords, plainQuestion } from "./parseRequest";
import { DecisionActions } from "./DecisionActions";
import { agentState } from "../api/fromContract";
import { useBridge } from "../api/bridge";
import { tabs } from "../concepts/next/tabs";
import { Transcript } from "../concepts/next/chatpane";
import { useTranscript } from "./transcript";
import { Composer } from "./Composer";
import { ItemActions } from "./ItemActions";
import { ReadOnlyHint } from "./act";
import { useActions } from "../api/actions";
import "./live.css";

/** A chat when the bridge serves only the contract: what Mast says about it, and the way into the conversation. */
/** What is asked, without the web addresses in it. */
const askTitle = (text: string) =>
  plainQuestion(
    clipWords(
      text
        .replace(/https?:\/\/\S+/g, "")
        .replace(/\s+/g, " ")
        .replace(/[:\s]+$/, "")
        .trim() || "A decision",
      120,
    ),
  );
/** The decisions this chat is waiting on, as cards at the end of the conversation, where the ask was made. */
function PendingAsks({ decisions }: { decisions: Decision[] }) {
  const { readOnly } = useActions();
  if (!decisions.length) return null;
  return (
    <div className="mn-pending" data-testid="pending-asks">
      {readOnly && <ReadOnlyHint verb="answer" />}
      {decisions.map((d) => (
        <section key={d.id} className="mn-pending-card" data-testid={`pending-${d.id}`}>
          <b>{askTitle(d.text)}</b>
          <div className="mn-pending-actions">
            <DecisionActions askId={d.id} linkClass="btn sm primary" />
            <button className="mn-link" onClick={() => tabs.open(`evidence:${d.id}`)}>
              Evidence
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
export function LiveChat({ id }: { id: string }) {
  const { snapshot } = useBridge();
  const chat = snapshot.chats.find((c) => c.id === id);
  const { msgs, pending, ready } = useTranscript(id);
  if (!chat)
    return (
      <div className="mn-empty" data-testid="chat-missing">
        This chat is no longer available.
      </div>
    );
  const items = snapshot.items.filter((i) => i.chatIds.includes(id));
  const decisions = snapshot.decisions.filter((d) => d.chatId === id);
  const parent = snapshot.chats.find((c) => c.id === chat.parentId);
  const state =
    decisions.length || agentState(chat.status) === "waiting" || agentState(chat.status) === "needs"
      ? "waiting on you"
      : agentState(chat.status);
  const line = [state, chat.model, chat.harness].filter(Boolean).join(" · ");
  return (
    <section className="mn-agentchat mn-live-chat" data-testid={`chat-${id}`} data-chat={id}>
      <header className="mn-chath">
        <b>{chat.title}</b>
        <span className="mut">{line}</span>
        <span className="grow" />
        <ItemActions chatId={id} />
      </header>
      <div className="mn-live-links-row">
        {parent && (
          <span>
            Started by{" "}
            <button className="mn-link" onClick={() => tabs.open(`chat:${parent.id}`)}>
              {parent.title}
            </button>
          </span>
        )}
        {items.map((i) => (
          <span key={i.id}>Item {i.title}</span>
        ))}
        {decisions.map((d) => (
          <span key={d.id}>
            Waiting on you:{" "}
            <button className="mn-link" onClick={() => tabs.open(`evidence:${d.id}`)}>
              {d.text}
            </button>
          </span>
        ))}
      </div>
      {!ready ? (
        <p className="mut">Loading the conversation…</p>
      ) : (
        <div className="mn-live-transcript">
          {pending && <p className="mut">Earlier messages are still loading…</p>}
          <Transcript msgs={msgs} empty="No messages yet." tail={<PendingAsks decisions={decisions} />} />
        </div>
      )}
      <Composer chat={chat} />
      <footer className="mn-chatfoot">
        {chat.deepLink ? (
          <a className="btn sm primary" href={chat.deepLink} data-testid="continue-in-mast">
            Open in Mast
          </a>
        ) : (
          <span className="mut">Mast can’t open this chat from here.</span>
        )}
      </footer>
    </section>
  );
}
