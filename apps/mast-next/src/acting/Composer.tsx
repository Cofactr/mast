import { useEffect, useRef, useState } from "react";
import type { Chat } from "../api/contract";
import { useActions, type Attachment } from "../api/actions";
import { ActionUnavailable, RunLine, useRun } from "./act";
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
const MAX_BYTES = 24 * 1024 * 1024;
const toBase64 = (f: File) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => no(r.error);
    r.readAsDataURL(f);
  });
const newId = () => globalThis.crypto?.randomUUID?.() ?? `u-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const busy = (c: Chat) => /work|run/i.test(c.status);

/** The message box at the foot of a chat. Enter sends, and the agent queues it when busy. */
export function Composer({ chat, onEditLastQueued, queueDraft }: { chat: Chat; onEditLastQueued?: () => void; queueDraft?: { text: string; attachments: Attachment[]; sequence: number } | null }) {
  const { api } = useActions();
  const [text, setText] = useState(() => drafts.get(chat.id) ?? "");
  const [pick, setPick] = useState(0);
  const [menuOff, setMenuOff] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const send = useRun(6000);
  const stop = useRun(4000);
  const [armed, setArmed] = useState(false);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const activeChat = useRef(chat.id);
  activeChat.current = chat.id;
  useEffect(() => () => void (armTimer.current && clearTimeout(armTimer.current)), []);
  useEffect(() => {
    setText(drafts.get(chat.id) ?? "");
    setFiles([]);
    setFileError(null);
  }, [chat.id]);
  const set = (v: string) => {
    setText(v);
    drafts.set(chat.id, v);
    setPick(0);
    setMenuOff(false);
  };
  useEffect(() => {
    if (queueDraft) { setFiles(current => [...current, ...queueDraft.attachments]); setText(current => { const combined = current ? `${current}\n\n${queueDraft.text}` : queueDraft.text; drafts.set(chat.id, combined); return combined; }); area.current?.focus(); }
  }, [queueDraft]);
  const slash = !menuOff && /^\/\S*$/.test(text) ? SLASH.filter((s) => s.cmd.startsWith(text.toLowerCase())) : [];
  const submit = async () => {
    const t = text.trim();
    if ((!t && !files.length) || !api) return;
    const r = await send.go(
      () => api.sendMessage(chat.id, t, files),
      (x) => (x.status === "queued" ? "Queued. The agent reads it after its current turn." : "Sent."),
    );
    if (r.ok && activeChat.current === chat.id) {
      setText((current) => {
        if (activeChat.current !== chat.id || current !== text) return current;
        drafts.set(chat.id, "");
        return "";
      });
      const sentIds = new Set(files.map((file) => file.uploadId));
      setFiles((current) => activeChat.current === chat.id ? current.filter((file) => !sentIds.has(file.uploadId)) : current);
    }
  };
  /** Stage images from the picker, a paste or a drop. Images only, and each under 24 MB. */
  const attach = async (list: File[]) => {
    const targetChat = chat.id;
    const images = list.filter((f) => f.type.startsWith("image/"));
    if (list.length && !images.length) return setFileError("Only images can be attached.");
    if (images.some((f) => f.size > MAX_BYTES)) return setFileError("That image is over 24 MB.");
    setFileError(null);
    try {
      const staged = await Promise.all(
        images.map(async (f) => ({ uploadId: newId(), fileName: f.name || "image.png", data: await toBase64(f) })),
      );
      if (activeChat.current === targetChat) setFiles((cur) => [...cur, ...staged]);
    } catch {
      if (activeChat.current === targetChat) setFileError("The image could not be read.");
    }
  };
  if (!api)
    return (
      <div className="mn-composer ro" data-testid="composer">
        <textarea disabled rows={1} aria-label="Message" placeholder="Message this chat" data-testid="composer-input" />
        <ActionUnavailable />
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
      {files.length > 0 && (
        <ul className="mn-files" data-testid="composer-files" aria-label="Attached images">
          {files.map((f) => (
            <li key={f.uploadId}>
              <span>{f.fileName}</span>
              <button
                className="mn-link"
                aria-label={`Remove ${f.fileName}`}
                data-testid={`file-remove-${f.fileName}`}
                onClick={() => setFiles(files.filter((x) => x !== f))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={area}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) {
            e.preventDefault();
            void attach(pasted);
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            void attach(Array.from(e.dataTransfer.files));
          }
        }}
        rows={2}
        aria-label="Message"
        data-testid="composer-input"
        placeholder={busy(chat) ? "Message this chat. It is read after the current turn." : "Message this chat. / for cards."}
        value={text}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" && !text && !files.length && onEditLastQueued) {
            e.preventDefault();
            onEditLastQueued();
            return;
          }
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
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          data-testid="composer-file"
          onChange={(e) => {
            void attach(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <button className="btn sm" data-testid="composer-attach" onClick={() => picker.current?.click()}>
          Attach image
        </button>
        <button
          className="btn sm primary"
          data-testid="composer-send"
          disabled={(!text.trim() && !files.length) || send.run.t === "sending"}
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
        {fileError && (
          <span className="mn-runline failed" role="alert" data-testid="composer-file-error">
            {fileError}
          </span>
        )}
        <RunLine run={send.run} testid="composer-status" />
        <RunLine run={stop.run} sending="Stopping…" testid="stop-status" />
      </div>
    </div>
  );
}
