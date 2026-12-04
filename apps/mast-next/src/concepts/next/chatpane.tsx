import { useEffect, useRef, useState } from "react";
import { Icon } from "../../ui";
import { usePlayer } from "../../player";
import { useWorld } from "../../world";
import { Card, type CardRef } from "../chat/cards";
import { Fold, MicIcon, SCRIPT, SLASH, type Msg } from "../chat/Chat";
import { VoiceComposer } from "../chat/Voice";

/** Cards-first chat, for every chat surface in Mast Next: the coordinator tab and a node's sheet. Agents answer in cards, one line of prose at most. */
let mid = 0;
const KEYWORD = (t: string) => {
  const l = t.toLowerCase();
  return l.includes("disk")
    ? SLASH[3]
    : l.includes("worker")
      ? SLASH[1]
      : l.includes("release")
        ? SLASH[4]
        : l.includes("wait") || l.includes("ask")
          ? SLASH[2]
          : l.includes("status")
            ? SLASH[0]
            : null;
};

export function CardComposer({
  onSend,
  onSlash,
  placeholder = "Ask a question, or type / to pick a card",
  taRef,
}: {
  onSend: (t: string) => void;
  onSlash: (s: (typeof SLASH)[number]) => void;
  placeholder?: string;
  taRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [v, setV] = useState("");
  const [voice, setVoice] = useState(false);
  const [sl, setSl] = useState(0);
  const own = useRef<HTMLTextAreaElement>(null);
  const ta = taRef ?? own;
  const slash = v.startsWith("/") ? SLASH.filter((s) => s.cmd.startsWith(v.split(" ")[0])) : [];
  const run = (s: (typeof SLASH)[number]) => {
    setV("");
    onSlash(s);
  };
  const send = () => {
    const t = v.trim();
    if (!t) return;
    if (slash.length) return run(slash[Math.min(sl, slash.length - 1)]);
    setV("");
    onSend(t);
  };
  return (
    <div className="cx-comp">
      {slash.length > 0 && (
        <ul className="cx-slash" data-testid="slash-menu">
          {slash.map((s, i) => (
            <li
              key={s.cmd}
              className={i === sl ? "on" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                run(s);
              }}
            >
              <b>{s.cmd}</b>
              <span>{s.hint}</span>
            </li>
          ))}
        </ul>
      )}
      {voice ? (
        <VoiceComposer
          onStop={(t) => {
            setVoice(false);
            setV(t);
            setTimeout(() => ta.current?.focus(), 0);
          }}
        />
      ) : (
        <div className="cx-in">
          <textarea
            ref={ta}
            data-testid="composer"
            rows={1}
            value={v}
            placeholder={placeholder}
            onChange={(e) => {
              setV(e.target.value);
              setSl(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (slash.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                setSl((n) => (n + (e.key === "ArrowDown" ? 1 : slash.length - 1)) % slash.length);
              } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              } else if (e.key === "Escape") {
                setV("");
                (e.target as HTMLElement).blur();
              }
            }}
          />
          <button className="cx-mic" data-testid="mic" aria-label="Dictate" title="Dictate" onClick={() => setVoice(true)}>
            <MicIcon />
          </button>
          <button className="cx-send" data-testid="send" aria-label="Send" onClick={send}>
            <Icon n="send" />
          </button>
        </div>
      )}
    </div>
  );
}

function Transcript({ msgs, onWalk, empty }: { msgs: Msg[]; onWalk: () => void; empty: string }) {
  const w = useWorld();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length]);
  return (
    <div className="cx-scroll" data-testid="transcript">
      {msgs.length === 0 && <div className="cx-empty">{empty}</div>}
      {msgs.map((m) =>
        m.who === "you" ? (
          <div key={m.id} className="cx-you" data-testid="msg-you">
            <span>{m.text}</span>
          </div>
        ) : (
          <div key={m.id} className="cx-ag" data-testid="msg-agent">
            {m.text && <p>{m.text}</p>}
            {m.cards?.map((c, i) => (
              <Card key={i} c={c} w={w} onWalk={onWalk} />
            ))}
            {m.log && <Fold log={m.log} />}
          </div>
        ),
      )}
      <div ref={end} />
    </div>
  );
}

/** The coordinator conversation: scripted answers arrive as the scenario steps; typing gets cards too. */
export function CoordChat({
  onWalk = () => {},
  composerRef,
}: {
  onWalk?: () => void;
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const p = usePlayer();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const done = useRef({ ch: "", i: 0 });
  useEffect(() => {
    if (!p.chapter) return;
    if (done.current.ch !== p.chapter || p.i < done.current.i) {
      done.current = { ch: p.chapter, i: 0 };
      setMsgs([]);
    }
    const add: Omit<Msg, "id">[] = [];
    for (let n = done.current.i + 1; n <= p.i; n++) add.push(...(SCRIPT[p.chapter]?.[n] ?? []));
    done.current.i = p.i;
    if (add.length) setMsgs((m) => [...m, ...add.map((x) => ({ ...x, id: ++mid }))]);
  }, [p.chapter, p.i]);
  const push = (...m: Omit<Msg, "id">[]) => setMsgs((x) => [...x, ...m.map((y) => ({ ...y, id: ++mid }))]);
  return (
    <section className="cx-conv nx-chat" data-testid="coord-chat">
      <Transcript
        msgs={msgs}
        onWalk={onWalk}
        empty="Ask “status?”, or press / to pick a card. Press play above to watch the coordinator answer."
      />
      <CardComposer
        taRef={composerRef}
        onSlash={(s) => {
          push({ who: "you", text: s.cmd });
          if (s.cmd === "/walk") onWalk();
          else push({ who: "agent", cards: s.cards, log: [`display_* (${s.cmd.slice(1)})`] });
        }}
        onSend={(t) => {
          const hit = KEYWORD(t) ?? SLASH[0];
          push({ who: "you", text: t }, { who: "agent", cards: hit.cards, log: [`display_* (${hit.cmd.slice(1)})`] });
        }}
      />
    </section>
  );
}

/** A node's chat: the node's own cards first (gate, agent report, metrics), then whatever you ask. Answers are cards. */
export function NodeChat({ seed, agentId, title }: { seed: Msg[]; agentId?: string; title: string }) {
  const [more, setMore] = useState<Msg[]>([]);
  const key = seed.map((m) => m.cards?.map((c) => c.k + c.ref).join()).join("|");
  useEffect(() => {
    setMore([]);
  }, [title]); // eslint-disable-line
  const push = (...m: Omit<Msg, "id">[]) => setMore((x) => [...x, ...m.map((y) => ({ ...y, id: ++mid }))]);
  void key;
  return (
    <section className="nx-nchat" data-testid="node-chat">
      <Transcript msgs={[...seed, ...more]} onWalk={() => {}} empty="No messages on this node yet." />
      <CardComposer
        placeholder={`Ask ${title}, or type / to pick a card`}
        onSlash={(s) => push({ who: "you", text: s.cmd }, { who: "agent", cards: s.cards, log: [`display_* (${s.cmd.slice(1)})`] })}
        onSend={(t) => {
          const hit = KEYWORD(t);
          push(
            { who: "you", text: t },
            hit
              ? { who: "agent", cards: hit.cards, log: [`display_* (${hit.cmd.slice(1)})`] }
              : {
                  who: "agent",
                  text: `Noted on ${title}.`,
                  cards: agentId ? [{ k: "report", ref: agentId } as CardRef] : [],
                  log: ["display_worker_report"],
                },
          );
        }}
      />
    </section>
  );
}
