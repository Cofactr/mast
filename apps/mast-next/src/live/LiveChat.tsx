import { useBridge } from "../api/bridge";
import { tabs } from "../concepts/next/tabs";
import { Transcript } from "../concepts/next/chatpane";
import { useTranscript } from "./transcript";
import "./live.css";

/** A chat when the bridge serves only the contract: what Mast says about it, and the way into the conversation. */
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
  const facts = [
    ["Status", chat.status],
    ["Model", chat.model],
    ["Harness", chat.harness],
  ].filter((f): f is [string, string] => !!f[1]);
  return (
    <section className="mn-agentchat mn-live-chat" data-testid={`chat-${id}`} data-chat={id}>
      <header className="mn-chath">
        <b>{chat.title}</b>
      </header>
      <dl className="mn-live-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        {parent && (
          <div>
            <dt>Started by</dt>
            <dd>
              <button className="mn-link" onClick={() => tabs.open(`chat:${parent.id}`)}>
                {parent.title}
              </button>
            </dd>
          </div>
        )}
        {items.map((i) => (
          <div key={i.id}>
            <dt>Item</dt>
            <dd>{i.title}</dd>
          </div>
        ))}
        {decisions.map((d) => (
          <div key={d.id}>
            <dt>Waiting on you</dt>
            <dd>
              <button className="mn-link" onClick={() => tabs.open(`evidence:${d.id}`)}>
                {d.text}
              </button>
            </dd>
          </div>
        ))}
      </dl>
      {!ready ? (
        <p className="mut">Loading the conversation…</p>
      ) : (
        <div className="mn-live-transcript">
          {pending && <p className="mut">Earlier messages are still loading…</p>}
          <Transcript msgs={msgs} empty="No messages yet." />
        </div>
      )}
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
