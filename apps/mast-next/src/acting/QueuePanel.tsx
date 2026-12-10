import { useEffect, useRef, useState } from "react";
import { nextApi } from "../api/engine";
import { transport } from "../api/bridge";
import type { Attachment } from "../api/actions";
import type { QueuedMessage, QueueState } from "../api/queue";
import { RunLine, useRun } from "./act";
import { ago } from "./time";
import "./act.css";

function useQueue(chatId: string): QueueState & { ids: Set<string> } {
  const [rows, setRows] = useState<QueueState & { ids: Set<string> }>({ rows: [], rejected: [], ids: new Set() });
  const q = transport.api?.queue;
  useEffect(() => {
    setRows({ rows: [], rejected: [], ids: new Set() });
    return q?.watch(chatId, state => setRows({ ...state, ids: new Set(state.rows.map(row => row.id)) }));
  }, [q, chatId]);
  return rows;
}
const cleanText = (text: string, paths: string[]) => {
  if (!paths.length) return text;
  const suffix = `\n\nAttached images (local files — open them to view):\n${paths.map(path => `- ${path}`).join("\n")}`;
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
};
const readFile = (file: File) => new Promise<Attachment>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve({ uploadId: crypto.randomUUID(), fileName: file.name, data: String(reader.result).split(",")[1] ?? "" });
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
const preview = (t: string) => (t.length > 140 ? `${t.slice(0, 140)}…` : t);

function Row({
  chatId,
  row,
  index,
  count,
  writable,
  editLast,
  pin,
  useDraft,
}: {
  chatId: string;
  row: QueuedMessage;
  index: number;
  count: number;
  writable: boolean;
  editLast: number;
  pin: (row: QueuedMessage | null) => void;
  useDraft: (text: string, attachments: Attachment[]) => void;
}) {
  const q = transport.api!.queue!;
  const [text, setText] = useState<string | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [previous, setPrevious] = useState<{ before: string; after: string } | null>(null);
  const [retained, setRetained] = useState<string[]>([]);
  const [added, setAdded] = useState<Attachment[]>([]);
  const [leaseError, setLeaseError] = useState<string | null>(null);
  const [baseText, setBaseText] = useState(row.text);
  const [lease, setLease] = useState<string | null>(null);
  const [armedNow, setArmedNow] = useState(false);
  const [armedDel, setArmedDel] = useState(false);
  const run = useRun(3000);
  const editing = text !== null;
  const hold = row.gate?.kind === "editing" && !editing;
  const arm = (set: (b: boolean) => void) => {
    set(true);
    setTimeout(() => set(false), 5000);
  };
  const begin = async () => {
    setLeaseError(null);
    pin(row);
    const initialText = cleanText(row.text, row.attachmentPaths ?? []);
    setRetained(row.attachmentPaths ?? []);
    setAdded([]);
    setText(initialText);
    const r = await run.go(() => q.beginEdit(chatId, row.id), "");
    if (r.ok) {
      setBaseText(cleanText(r.value.text, row.attachmentPaths ?? []));
      setPrevious(null);
      setLease(r.value.leaseId);
      setText(cleanText(r.value.text, row.attachmentPaths ?? []));
      run.reset();
    }
  };
  const lastRequest = useRef(editLast);
  useEffect(() => {
    if (lastRequest.current !== editLast && index === count - 1 && writable && !editing) void begin();
    lastRequest.current = editLast;
  }, [editLast]);
  useEffect(() => {
    if (!lease || !q.renewEdit) return;
    const timer = setInterval(() => void q.renewEdit!(chatId, row.id, lease).catch(() => { clearInterval(timer); setLeaseError("Could not renew the edit. Save your draft before leaving."); }), 30000);
    return () => clearInterval(timer);
  }, [chatId, row.id, lease, q]);
  useEffect(() => { if (editing && run.run.t !== "sending") editor.current?.focus(); }, [editing, run.run.t]);
  const save = async () => {
    if (run.run.t === "sending") return;
    const r = await run.go(() => lease ? q.finishEdit(chatId, row.id, lease, text!, retained, added) : Promise.reject(new Error("Already sent. Your draft is kept.")), "Saved.");
    if (r.ok) { setPrevious({ before: baseText, after: text!.trim() || "See the attached image(s)." }); setText(null); setLease(null); }
  };
  const copyDraft = async () => {
    const result = await run.go(async () => {
      const copies: Attachment[] = [];
      for (const path of retained) {
        let offset = 0, data = "", name = "image";
        for (let count = 0; count < 1000; count++) {
          const chunk = await nextApi.readAttachment(chatId, path, offset);
          data += chunk.data; name = chunk.name;
          if (data.length > 32 * 1024 * 1024) throw new Error("Image is too large to copy.");
          if (chunk.done) { copies.push({ uploadId: crypto.randomUUID(), fileName: name, data }); break; }
          if (chunk.nextOffset <= offset || count === 999) throw new Error("Image could not be copied.");
          offset = chunk.nextOffset;
        }
      }
      useDraft(text!, [...copies, ...added]);
    }, "");
    if (result.ok) await cancel();
  };
  const cancel = async () => {
    if (lease) await q.cancelEdit(chatId, row.id, lease).catch(() => {});
    setText(null);
    setLease(null);
    pin(null);
    run.reset();
  };
  return (
    <li className="mn-qrow" data-testid={`queued-${row.id}`} data-gate={row.gate?.kind ?? ""}>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <textarea
            ref={editor}
            disabled={run.run.t === "sending"}
            rows={2}
            aria-label="Edit queued message"
            data-testid={`queue-edit-${row.id}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void save();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                void cancel();
              }
            }}
          />
          {leaseError && <p role="alert">{leaseError}</p>}
          <ul aria-label="Attached images">{retained.map(path => <li key={path}>{path.split("/").pop()} <button type="button" onClick={() => setRetained(retained.filter(value => value !== path))}>Remove</button></li>)}{added.map(file => <li key={file.uploadId}>{file.fileName} <button type="button" onClick={() => setAdded(added.filter(value => value !== file))}>Remove</button></li>)}</ul>
          <label className="btn sm">Attach image<input type="file" accept="image/*" multiple hidden onChange={async event => {
            const files = Array.from(event.target.files ?? []); event.target.value = "";
            if (files.some(file => !file.type.startsWith("image/") || file.size > 24 * 1024 * 1024)) return;
            const filesRead = await Promise.all(files.map(readFile));
            setAdded(current => [...current, ...filesRead]);
          }} /></label>
          {run.run.t === "failed" && <button type="button" onClick={() => void copyDraft()}>Use draft in composer</button>}
          <span className="mn-composer-row">
            <button className="btn sm primary" data-testid={`queue-save-${row.id}`} disabled={run.run.t === "sending"}>
              Save
            </button>
            <button type="button" className="btn sm" data-testid={`queue-cancel-${row.id}`} disabled={run.run.t === "sending"} onClick={() => void cancel()}>
              Cancel
            </button>
          </span>
        </form>
      ) : (
        <>
          <p>
            <span data-testid={`queued-text-${row.id}`}>{preview(row.text)}</span>
            {row.attachments > 0 && <small> · {row.attachments === 1 ? "1 image" : `${row.attachments} images`}</small>}
            <small className="mut">
              {" "}
              · {ago(row.issuedAt)}
              {row.editedAt ? " · edited" : ""}
            </small>
          </p>
          {hold && <p className="mut">Someone is editing this. It will not send until they finish.</p>}
          {row.gate?.kind === "reviewRequired" && (
            <p className="mut" data-testid={`review-${row.id}`}>
              An edit was left open. Review this before it sends.
            </p>
          )}
          {row.gate?.kind === "contextReset" && <p className="mut">The agent needs a fresh session for this one. Use Mast to confirm.</p>}
          {writable && (
            <span className="mn-composer-row">
              {q.canEdit === false ? (
                <span className="mut mn-hint" data-testid={`queue-edit-mast-${row.id}`}>
                  Not available in Mast Next yet
                </span>
              ) : (
                <button className="btn sm" data-testid={`queue-edit-btn-${row.id}`} disabled={hold} onClick={() => void begin()}>
                  {row.gate?.kind === "reviewRequired" ? "Review" : "Edit"}
                </button>
              )}
              <button
                className="btn sm"
                aria-label="Move up"
                data-testid={`queue-up-${row.id}`}
                disabled={index === 0}
                onClick={() => void run.go(() => q.move(chatId, row.id, index - 1), "")}
              >
                Up
              </button>
              <button
                className="btn sm"
                aria-label="Move down"
                data-testid={`queue-down-${row.id}`}
                disabled={index === count - 1}
                onClick={() => void run.go(() => q.move(chatId, row.id, index + 1), "")}
              >
                Down
              </button>
              <button
                className="btn sm"
                data-testid={`queue-steer-${row.id}`}
                onClick={() => void run.go(() => q.steer(chatId, row.id), "Added to the running turn.")}
              >
                Steer
              </button>
              <button
                className="btn sm"
                data-testid={`queue-now-${row.id}`}
                onClick={async () => {
                  const r = await run.go(
                    () => q.sendNow(chatId, row.id),
                    (x) => (x.status === "sent" ? "Sent." : ""),
                  );
                  if (r.ok && r.value.status === "confirmationRequired") {
                    run.reset();
                    arm(setArmedNow);
                  } else setArmedNow(false);
                }}
              >
                {armedNow ? "Press again to stop the turn and send" : "Send now"}
              </button>
              <button
                className="btn sm"
                data-testid={`queue-remove-${row.id}`}
                onClick={async () => {
                  const r = await run.go(
                    () => q.remove(chatId, row.id),
                    (x) => (x.status === "done" ? "Removed." : ""),
                  );
                  if (r.ok && r.value.status === "confirmationRequired") {
                    run.reset();
                    arm(setArmedDel);
                  } else setArmedDel(false);
                }}
              >
                {armedDel ? "Press again to remove" : "Remove"}
              </button>
            </span>
          )}
        </>
      )}
      {previous !== null && !editing && <div className="toast" role="status">Saved. <button onClick={async () => {
        const original = previous.before;
        const result = await run.go(async () => {
          const acquired = await q.beginEdit(chatId, row.id);
          const current = cleanText(acquired.text, row.attachmentPaths ?? []).trim();
          if (current !== previous.after) {
            await q.cancelEdit(chatId, row.id, acquired.leaseId);
            throw new Error("The queued message changed. Undo was not applied.");
          }
          await q.finishEdit(chatId, row.id, acquired.leaseId, original);
        }, "Restored.");
        if (result.ok) { setPrevious(null); pin(null); }
      }}>Undo</button><button aria-label="Dismiss" onClick={() => { setPrevious(null); pin(null); }}>×</button></div>}
      <RunLine run={run.run} testid={`queue-status-${row.id}`} sending="Working…" />
    </li>
  );
}

/** The messages waiting behind a busy agent: edit under a lease, reorder, remove, send now, steer. */
export function QueuePanel({ chatId, editLast = 0, useDraft }: { chatId: string; editLast?: number; useDraft: (text: string, attachments: Attachment[]) => void }) {
  const [pinned, setPinned] = useState<QueuedMessage | null>(null);
  useEffect(() => setPinned(null), [chatId]);
  const { rows, rejected, ids } = useQueue(chatId);
  const q = transport.api?.queue;
  const visibleRows = pinned && !ids.has(pinned.id) ? [...rows, pinned] : rows;
  if (!q || (visibleRows.length === 0 && rejected.length === 0)) return null;
  const writable = q.canWrite !== false;
  const blocked = q.canWrite === false;
  return (
    <section className="mn-queue" data-testid="queue-panel" aria-label="Queued messages">
      {visibleRows.length > 0 && (
        <>
          <h4>
            Queued <small>{rows.length}</small>
          </h4>
          {blocked && (
            <span className="mut mn-hint" data-testid="use-mast-hint">
              Changing the queue is not available in Mast Next yet.
            </span>
          )}
          <ul>
            {visibleRows.map((r, i) => (
              <Row key={r.id} chatId={chatId} row={r} index={i} count={rows.length} writable={writable && (!pinned || pinned.id === r.id)} editLast={editLast} pin={setPinned} useDraft={useDraft} />
            ))}
          </ul>
        </>
      )}
      {rejected.length > 0 && (
        <div data-testid="rejected-sends">
          <h4>
            Not sent <small>{rejected.length}</small>
          </h4>
          <ul>
            {rejected.map((r) => (
              <li key={r.id} className="mn-qrow" data-testid={`rejected-${r.id}`}>
                <p>{r.message}</p>
                <small className="mut">{ago(r.issuedAt)}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
