import { useEffect, useRef, useState } from "react";
import { VerbPill } from "../../dots";
import { Icon } from "../../ui";
import { usePlayer } from "../../player";
import { summary, useWorld } from "../../world";
import { ConceptHeader, ScenarioBar, TabStrip, useTheme, type ConceptProps, type TabDef } from "../common/scenario";
import { Card, type CardRef } from "./cards";
import { Walkthrough } from "./Walk";
import { VoiceComposer } from "./Voice";
import "./chat.css";

export interface Msg {
  id: number;
  who: "you" | "agent";
  text?: string;
  cards?: CardRef[];
  log?: string[];
}
const C = (k: CardRef["k"], ref?: string): CardRef => ({ k, ref });
/** What the coordinator answers at each scripted step. Cards read live data from the world; prose is at most one line. */
export const SCRIPT: Record<string, Record<number, Omit<Msg, "id">[]>> = {
  morning: {
    1: [
      { who: "you", text: "status?" },
      {
        who: "agent",
        text: "Release 123 is ready to restart.",
        cards: [C("status")],
        log: ["display_status", "read release 123 job", "list_chats (6)"],
      },
    ],
    2: [{ who: "agent", cards: [C("deck", "release")], log: ["display_release"] }],
    3: [
      {
        who: "agent",
        text: "2 asks are waiting on you.",
        cards: [C("questions", "q-preview,q-merge-docs")],
        log: ["work_outline_read_subtree"],
      },
    ],
    4: [{ who: "agent", cards: [C("workers")], log: ["display_workers"] }],
    5: [{ who: "agent", cards: [C("metric", "disk")], log: ["display_system"] }],
    6: [{ who: "agent", cards: [C("report", "a-coord")], log: ["display_worker_report"] }],
  },
  pipeline: {
    1: [
      { who: "you", text: "Ship the D6 display cards." },
      { who: "agent", text: "Planning first.", cards: [C("plan")], log: ["read_chat", "artifact_get_plan", "spawn plan agent"] },
    ],
    2: [{ who: "agent", cards: [C("questions", "q-plan")], log: ["work_outline_create_user_action_request"] }],
    3: [{ who: "agent", text: "Approved. Implementing." }],
    4: [{ who: "agent", cards: [C("workers"), C("metric", "run-tests")], log: ["cargo test -p mast-ui (running)", "display_tests"] }],
    5: [{ who: "agent", cards: [C("report", "a-impl")], log: ["display_worker_report"] }],
    6: [
      {
        who: "agent",
        text: "Ready for your review.",
        cards: [C("review", "q-review-1")],
        log: ["git diff", "work_outline_create_user_action_request"],
      },
    ],
    7: [{ who: "agent", text: "Changes requested (1 of 3). Back to implement." }],
    9: [{ who: "agent", text: "Fixed and re-tested.", cards: [C("compare")], log: ["edit tests_card.rs", "cargo test -p mast-ui"] }],
    10: [{ who: "agent", cards: [C("review", "q-review-2")] }],
    11: [{ who: "agent", text: "Releasing.", cards: [C("deck", "pipe")], log: ["display_release"] }],
    13: [{ who: "agent", cards: [C("metric", "soak")], log: ["display_job"] }],
    15: [{ who: "agent", text: "Release 123 is installed. Restart Mast to pick it up.", cards: [C("status")], log: ["display_status"] }],
  },
};
export const SLASH: { cmd: string; hint: string; cards: CardRef[] }[] = [
  { cmd: "/status", hint: "status card", cards: [C("status")] },
  { cmd: "/workers", hint: "agent list", cards: [C("workers")] },
  { cmd: "/asks", hint: "what needs you", cards: [C("questions", "q-preview,q-merge-docs")] },
  { cmd: "/disk", hint: "disk free", cards: [C("metric", "disk")] },
  { cmd: "/release", hint: "release deck", cards: [C("deck", "release")] },
  { cmd: "/walk", hint: "walk through the diff", cards: [] },
];
let mid = 0;

function Rail({ onAsks }: { onAsks: () => void }) {
  const w = useWorld();
  const s = summary(w);
  const ev = w.events.slice(0, 5);
  return (
    <aside className="cx-rail" data-testid="rail">
      <div className="cx-rs" data-testid="rail-status">
        <b>
          {s.working} of {s.total} agents working
        </b>
        <span>
          disk {s.disk} GB free · release 123 {s.release === "ready" ? "ready" : "queued"}
        </span>
      </div>
      <button className={`cx-needs${s.asks ? " on" : ""}`} data-testid="rail-needs" onClick={onAsks} disabled={!s.asks}>
        <Icon n="flag" />
        {s.asks} need{s.asks === 1 ? "s" : ""} you<kbd className="cc-kbd">g</kbd>
      </button>
      <div className="cx-rl">
        {w.agents.map((a) => (
          <div key={a.id} className={`cx-ra ${a.state}`} data-testid={`rail-agent-${a.id}`}>
            <span className="cx-rn">{a.name}</span>
            {a.state === "working" ? <VerbPill verbs={a.verb} hue={a.hue} still /> : <span className="cx-rv">{a.verb}</span>}
            {a.pips && (
              <span className="cx-pips">
                <i style={{ width: `${(a.pips.done / a.pips.total) * 100}%` }} />
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="cx-log">
        <h5>Log</h5>
        {ev.map((e) => (
          <div key={e.id}>
            <time>{e.t}</time>
            {e.text}
          </div>
        ))}
      </div>
    </aside>
  );
}

export function ChatApp(props: ConceptProps) {
  useTheme("dark");
  const p = usePlayer();
  const w = useWorld();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const done = useRef({ ch: "", i: 0 });
  const [tabs, setTabs] = useState<TabDef[]>([{ id: "chat", title: "Mast Dev", icon: "spark" }]);
  const [tab, setTab] = useState("chat");
  const [v, setV] = useState("");
  const [voice, setVoice] = useState(false);
  const [sl, setSl] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const pane = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length]);
  const walk = () => {
    setTabs((t) =>
      t.some((x) => x.id === "walk") ? t : [...t, { id: "walk", title: "Walkthrough: D6 cards", closable: true, icon: "tree" }],
    );
    setTab("walk");
  };
  const push = (...m: Omit<Msg, "id">[]) => setMsgs((x) => [...x, ...m.map((y) => ({ ...y, id: ++mid }))]);
  const slash = v.startsWith("/") ? SLASH.filter((s) => s.cmd.startsWith(v.split(" ")[0])) : [];
  const run = (s: (typeof SLASH)[number]) => {
    setV("");
    push({ who: "you", text: s.cmd });
    if (s.cmd === "/walk") walk();
    else push({ who: "agent", cards: s.cards, log: ["display_* (" + s.cmd.slice(1) + ")"] });
  };
  const send = () => {
    const t = v.trim();
    if (!t) return;
    if (slash.length) return run(slash[Math.min(sl, slash.length - 1)]);
    setV("");
    const l = t.toLowerCase();
    const hit = l.includes("disk")
      ? SLASH[3]
      : l.includes("worker")
        ? SLASH[1]
        : l.includes("release")
          ? SLASH[4]
          : l.includes("wait") || l.includes("ask")
            ? SLASH[2]
            : SLASH[0];
    push({ who: "you", text: t }, { who: "agent", cards: hit.cards, log: ["display_* (" + hit.cmd.slice(1) + ")"] });
  };
  const toAsks = () =>
    pane.current
      ?.querySelector("[data-ask]:not(:has([data-testid=ask-recorded]))")
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  const tabDefs = tabs.map((t) => (t.id === "chat" ? { ...t, badge: summary(w).asks || undefined } : t));
  return (
    <div
      className="cc-root cx-root"
      data-testid="chat-app"
      onKeyDown={(e) => {
        const t = e.target as HTMLElement;
        if (t.tagName === "TEXTAREA" || tab !== "chat") return;
        if (e.key === "g") toAsks();
        if (e.key === "/" || e.key === "i") {
          e.preventDefault();
          ta.current?.focus();
          if (e.key === "/") setV("/");
        }
      }}
      tabIndex={-1}
    >
      <ConceptHeader
        name="E · Chat, cards first"
        pitch="Today's Mast conversation, but agents answer in cards: facts from the source, one line of prose at most."
      />
      <ScenarioBar {...props} />
      <TabStrip
        tabs={tabDefs}
        active={tab}
        onPick={setTab}
        onClose={(id) => {
          setTabs((t) => t.filter((x) => x.id !== id));
          setTab("chat");
        }}
      />
      {tab === "walk" ? (
        <Walkthrough />
      ) : (
        <div className="cx-body">
          <section className="cx-conv">
            <div className="cx-scroll" ref={pane} data-testid="transcript">
              {msgs.length === 0 && (
                <div className="cx-empty">
                  Ask “status?” or press <kbd className="cc-kbd">/</kbd> for cards. Or press play above.
                </div>
              )}
              {msgs.map((m) =>
                m.who === "you" ? (
                  <div key={m.id} className="cx-you" data-testid="msg-you">
                    <span>{m.text}</span>
                  </div>
                ) : (
                  <div key={m.id} className="cx-ag" data-testid="msg-agent">
                    {m.text && <p>{m.text}</p>}
                    {m.cards?.map((c, i) => (
                      <Card key={i} c={c} w={w} onWalk={walk} />
                    ))}
                    {m.log && <Fold log={m.log} />}
                  </div>
                ),
              )}
              <div ref={end} />
            </div>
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
                    placeholder="Ask, or type / for cards"
                    onChange={(e) => {
                      setV(e.target.value);
                      setSl(0);
                    }}
                    onKeyDown={(e) => {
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
          </section>
          <Rail onAsks={toAsks} />
        </div>
      )}
    </div>
  );
}
export const MicIcon = () => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
export function Fold({ log }: { log: string[] }) {
  const [o, setO] = useState(false);
  return (
    <div className={`cx-fold${o ? " open" : ""}`} data-testid="log-fold">
      <button onClick={() => setO(!o)} aria-expanded={o}>
        <Icon n="chevron" />
        Log ({log.length} step{log.length > 1 ? "s" : ""})
      </button>
      {o && log.map((l, i) => <code key={i}>{l}</code>)}
    </div>
  );
}
export default ChatApp;
