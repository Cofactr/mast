import { useEffect, useRef, useState } from "react";
import { transport, useBridge } from "../api/bridge";
import type { QueuedMessage, QueueState } from "../api/queue";
import { RunLine, useRun } from "./act";
import { ago } from "./time";
import "./act.css";

function useQueue(chatId: string): QueueState {
  const [rows, setRows] = useState<QueueState>({ rows: [], rejected: [] });
  const q = transport.api?.queue;
  useEffect(() => {
    setRows({ rows: [], rejected: [] });
    return q?.watch(chatId, setRows);
  }, [q, chatId]);
  return rows;
}
const preview = (t: string) => (t.length > 140 ? `${t.slice(0, 140)}…` : t);

function Row({
  chatId,
  row,
  index,
  count,
  writable,
  editLast,
}: {
  chatId: string;
  row: QueuedMessage;
  index: number;
  count: number;
  writable: boolean;
  editLast: number;
}) {
  const q = transport.api!.queue!;
  const [text, setText] = useState<string | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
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
    const r = await run.go(() => q.beginEdit(chatId, row.id), "");
    if (r.ok) {
      setPrevious(null);
      setLease(r.value.leaseId);
      setText(r.value.text);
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
    const timer = setInterval(() => void q.renewEdit!(chatId, row.id, lease).catch(() => {}), 30000);
    return () => clearInterval(timer);
  }, [chatId, row.id, lease, q]);
  const save = async () => {
    const r = await run.go(() => q.finishEdit(chatId, row.id, lease!, text!), text!.trim() ? "Saved." : "Removed.");
    if (r.ok) { setPrevious(row.text); setText(null); setLease(null); }
  };
  const cancel = async () => {
    if (lease) await q.cancelEdit(chatId, row.id, lease).catch(() => {});
    setText(null);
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
            autoFocus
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
          <span className="mn-composer-row">
            <button className="btn sm primary" data-testid={`queue-save-${row.id}`} disabled={run.run.t === "sending"}>
              {text.trim() ? "Save" : "Remove"}
            </button>
            <button type="button" className="btn sm" data-testid={`queue-cancel-${row.id}`} onClick={() => void cancel()}>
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
        const original = previous;
        const result = await run.go(async () => {
          const acquired = await q.beginEdit(chatId, row.id);
          await q.finishEdit(chatId, row.id, acquired.leaseId, original);
        }, "Restored.");
        if (result.ok) setPrevious(null);
      }}>Undo</button><button aria-label="Dismiss" onClick={() => setPrevious(null)}>×</button></div>}
      <RunLine run={run.run} testid={`queue-status-${row.id}`} sending="Working…" />
    </li>
  );
}

/** The messages waiting behind a busy agent: edit under a lease, reorder, remove, send now, steer. */
export function QueuePanel({ chatId, editLast = 0 }: { chatId: string; editLast?: number }) {
  const { snapshot } = useBridge();
  const { rows, rejected } = useQueue(chatId);
  const q = transport.api?.queue;
  if (!q || (rows.length === 0 && rejected.length === 0)) return null;
  const writable = q.canWrite !== false;
  const blocked = q.canWrite === false;
  return (
    <section className="mn-queue" data-testid="queue-panel" aria-label="Queued messages">
      {rows.length > 0 && (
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
            {rows.map((r, i) => (
              <Row key={r.id} chatId={chatId} row={r} index={i} count={rows.length} writable={writable} editLast={editLast} />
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
