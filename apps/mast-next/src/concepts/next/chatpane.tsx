import { useEffect, useRef, useState } from "react";
import { bridge } from "../../api/bridge";
import { mastChatLink } from "../../decide";
import { TurnError } from "../../acting/TurnError";
import { useDomain } from "../../api/domain";
import { nextApi } from "../../api/engine";
import { imageLoader } from "../../acting/image-loader";
import { useEscapeLayer } from "../../escape";
import { Inline } from "../../acting/RichText";
import { Markdown } from "../../acting/Markdown";
import { DisplayCard } from "../../acting/DisplayCard";
import { ToolLog } from "../../acting/ToolLog";
import { Card } from "../chat/cards";
import { Fold, SLASH, type Msg } from "../chat/Chat";

const loadImage = imageLoader(nextApi.readAttachment);
function TranscriptImage({ chatId, path, name }: { chatId: string; path: string; name: string }) {
  const [source, setSource] = useState("");
  const [expanded, setExpanded] = useState(false);
  useEscapeLayer(() => setExpanded(false), expanded);
  useEffect(() => {
    let live = true;
    void loadImage(chatId, path).then((value) => { if (live) setSource(value); }, () => {});
    return () => { live = false; };
  }, [chatId, path]);
  return <figure className="mn-transcript-image"><button type="button" disabled={!source} onClick={() => setExpanded(true)} aria-label={`Enlarge ${name}`}>
    {source ? <img src={source} alt={name} /> : <span>Image unavailable</span>}</button><figcaption>{name}</figcaption>
    {expanded && <div className="mn-dialog-back" onClick={() => setExpanded(false)}><div className="mn-image-enlarged" role="dialog" aria-label={name}><button type="button" onClick={() => setExpanded(false)}>Close</button><img src={source} alt={name} /></div></div>}
  </figure>;
}

/** A chat transcript: cards first, one line of prose at most. */
export function Transcript({ msgs: all, empty, tail, chatId }: { msgs: Msg[]; empty: string; tail?: React.ReactNode; chatId?: string }) {
  const w = useDomain();
  // a long conversation shows its latest messages; earlier ones are one click away
  const [shown, setShown] = useState(100);
  const msgs = all.length > shown ? all.slice(-shown) : all;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length]);
  return (
    <div className="cx-scroll" data-testid="transcript">
      {all.length > msgs.length && (
        <button className="mn-link mn-earlier" data-testid="show-earlier" onClick={() => setShown((n) => n + 100)}>
          Show {Math.min(100, all.length - msgs.length)} of {all.length - msgs.length} earlier messages
        </button>
      )}
      {msgs.length === 0 && <div className="cx-empty">{empty}</div>}
      {msgs.map((m) =>
        m.who === "you" ? (
          <div key={m.id} className="cx-you" data-testid="msg-you">
            <span>
              <Inline text={m.text ?? ""} />
            </span>
            {chatId && m.images?.map((image, index) => <TranscriptImage key={index} chatId={chatId} {...image} />)}
            {m.queued && (
              <em className="mn-queued" data-testid="msg-queued">
                Queued
              </em>
            )}
          </div>
        ) : (
          <div key={m.id} className="cx-ag" data-testid="msg-agent">
            {m.text && (
              <Markdown text={m.text} />
            )}
            {chatId && m.images?.map((image, index) => <TranscriptImage key={index} chatId={chatId} {...image} />)}
            {m.cards?.map((c, i) => (
              <Card key={i} c={c} w={w} onWalk={() => {}} />
            ))}
            {m.display?.map((d, i) => (
              <DisplayCard key={`d${i}`} card={d} />
            ))}
            {m.error && <TurnError chatId={chatId} entryId={m.entryId} message={m.error} latest={m === all[all.length - 1]} />}
            {m.steps && m.steps.length > 0 ? <ToolLog steps={m.steps} /> : m.log && <Fold log={m.log} />}
          </div>
        ),
      )}
      {tail}
      <div ref={end} />
    </div>
  );
}

/** The footer of a walkthrough chat: a link into the same chat in Mast. */
function ContinueInMast({ chatId }: { chatId: string }) {
  const chat = bridge.get().snapshot.chats.find((c) => c.id === chatId);
  const href = chat ? chat.deepLink : mastChatLink(chatId);
  if (!href) return <footer className="mn-chatfoot mut">Mast can’t open this chat from here.</footer>;
  return (
    <footer className="mn-chatfoot">
      <a className="btn sm primary" href={href} data-testid="continue-in-mast">
        Continue in Mast
      </a>
      <span className="mut">This window only reads the chat.</span>
    </footer>
  );
}

const log = (cmd: string) => [`display_* (${cmd.slice(1)})`];
/** What the coordinator chat has said so far. */
const COORD: Msg[] = [
  { id: 1, who: "you", text: "status?" },
  { id: 2, who: "agent", cards: SLASH[0].cards, log: log(SLASH[0].cmd) },
  { id: 3, who: "you", text: "who is waiting on me?" },
  { id: 4, who: "agent", cards: SLASH[2].cards, log: log(SLASH[2].cmd) },
];

/** The coordinator conversation. */
export function CoordChat({ chatId = "a-coord" }: { chatId?: string }) {
  return (
    <section className="cx-conv mn-chat" data-testid="coord-chat">
      <Transcript msgs={COORD} empty="No messages yet." />
      <ContinueInMast chatId={chatId} />
    </section>
  );
}

/** A node's chat: the node's own cards first (gate, agent report, metrics). */
export function NodeChat({ seed, agentId }: { seed: Msg[]; agentId?: string; title: string }) {
  return (
    <section className="mn-nchat" data-testid="node-chat">
      <Transcript msgs={seed} empty="No messages on this node yet." />
      {agentId && <ContinueInMast chatId={agentId} />}
    </section>
  );
}
