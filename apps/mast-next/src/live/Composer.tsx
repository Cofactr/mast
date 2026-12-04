import { useEffect, useRef, useState } from "react";
import type { Chat } from "../api/contract";
import { useActions } from "../api/actions";
import { ReadOnlyHint, RunLine, useRun } from "./act";
import "./act.css";

/** `/` asks the agent for one of its cards. Picking one fills the message; sending it asks. */
export const SLASH: { cmd: string; hint: string; text: string }[] = [
  { cmd: "/status", hint: "Where this stands", text: "Show a status card for this chat." },
  { cmd: "/workers", hint: "Who is working on what", text: "Show a workers card." },
  { cmd: "/tests", hint: "Test results", text: "Show a tests card for the latest run." },
  { cmd: "/release", hint: "What is ready to ship", text: "Show a release card." },
  { cmd: "/compare", hint: "Before and after", text: "Show a compare card for the last change." },
  { cmd: "/questions", hint: "What is still open", text: "Show a questions card with what is still open." },
];
const drafts = new Map<string, string>();
const busy = (c: Chat) => /work|run/i.test(c.status);

/** The message box at the foot of a chat. Read-only shows why it can't send; otherwise Enter sends, and the agent queues it when busy. */
export function Composer({ chat }: { chat: Chat }) {
  const { api, readOnly } = useActions();
  const [text, setText] = useState(() => drafts.get(chat.id) ?? "");
  const [pick, setPick] = useState(0);
  const [menuOff, setMenuOff] = useState(false);
  const send = useRun(6000);
  const stop = useRun(4000);
  const [armed, setArmed] = useState(false);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => void (armTimer.current && clearTimeout(armTimer.current)), []);
  useEffect(() => {
    setText(drafts.get(chat.id) ?? "");
  }, [chat.id]);
  const set = (v: string) => {
    setText(v);
    drafts.set(chat.id, v);
    setPick(0);
    setMenuOff(false);
  };
  const slash = !menuOff && /^\/\S*$/.test(text) ? SLASH.filter((s) => s.cmd.startsWith(text.toLowerCase())) : [];
  const submit = async () => {
    const t = text.trim();
    if (!t || !api) return;
    const r = await send.go(
      () => api.sendMessage(chat.id, t),
      (x) => (x.status === "queued" ? "Queued. The agent reads it after its current turn." : "Sent."),
    );
    if (r.ok) set("");
  };
  if (readOnly || !api)
    return (
      <div className="mn-composer ro" data-testid="composer">
        <textarea disabled rows={1} aria-label="Message" placeholder="Message this chat" data-testid="composer-input" />
        <ReadOnlyHint />
      </div>
    );
  return (
    <div className="mn-composer" data-testid="composer">
      {slash.length > 0 && (
        <ul className="mn-slash" role="listbox" aria-label="Cards" data-testid="composer-slash">
          {slash.map((s, i) => (
            <li
              key={s.cmd}
              role="option"
              aria-selected={i === pick}
              className={i === pick ? "on" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                set(s.text);
              }}
            >
              <b>{s.cmd}</b>
              <span>{s.hint}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={area}
        rows={2}
        aria-label="Message"
        data-testid="composer-input"
        placeholder={busy(chat) ? "Message this chat. It is read after the current turn." : "Message this chat. / for cards."}
        value={text}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (slash.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setPick((p) => (p + (e.key === "ArrowDown" ? 1 : slash.length - 1)) % slash.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              set(slash[pick].text);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setMenuOff(true);
              return;
            }
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <div className="mn-composer-row">
        <button
          className="btn sm primary"
          data-testid="composer-send"
          disabled={!text.trim() || send.run.t === "sending"}
          onClick={() => void submit()}
        >
          Send
        </button>
        {busy(chat) && (
          <button
            className="btn sm"
            data-testid="composer-stop"
            disabled={stop.run.t === "sending"}
            onClick={async () => {
              if (armTimer.current) clearTimeout(armTimer.current);
              const r = await stop.go(
                () => api.stopChat(chat.id),
                (x) => (x.status === "stopped" ? "Stopped." : ""),
              );
              if (r.ok && r.value.status === "confirmationRequired") {
                stop.reset();
                setArmed(true);
                armTimer.current = setTimeout(() => setArmed(false), 5000);
              } else setArmed(false);
            }}
          >
            {armed ? "Press again to stop" : "Stop"}
          </button>
        )}
        <RunLine run={send.run} testid="composer-status" />
        <RunLine run={stop.run} sending="Stopping…" testid="stop-status" />
      </div>
    </div>
  );
}
