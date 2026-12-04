import { useState } from "react";
import type { ArtifactComment, ArtifactsApi } from "../api/artifacts";
import { RunLine, useRun } from "./act";
import "./artifacts.css";

/** The comments on one row, section or question, with Resolve and Reopen, and a box to add one. Writing needs Read-only off. */
export function Comments({
  api,
  artifactId,
  anchor,
  quote,
  comments,
  writable,
  onChange,
}: {
  api: ArtifactsApi;
  artifactId: string;
  anchor: string;
  quote: string;
  comments: ArtifactComment[];
  writable: boolean;
  onChange: () => void;
}) {
  const mine = comments.filter((c) => c.anchor === anchor);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const run = useRun(3000);
  if (!mine.length && !writable) return null;
  return (
    <div className="mn-comments" data-testid={`comments-${anchor}`}>
      {mine.map((c) => (
        <p key={c.id} className={`mn-comment${c.resolved ? " resolved" : ""}`} data-testid={`comment-${c.id}`}>
          <span>{c.text}</span>
          {c.resolved && <small> Resolved</small>}
          {writable && (
            <button
              className="mn-link"
              data-testid={`resolve-${c.id}`}
              onClick={() =>
                void run
                  .go(
                    () => api.resolveComment(artifactId, c.id, !c.resolved),
                    (w) => (w.notified === false ? "Saved; the owner chat wasn’t notified." : c.resolved ? "Reopened." : "Resolved."),
                  )
                  .then((r) => r.ok && onChange())
              }
            >
              {c.resolved ? "Reopen" : "Resolve"}
            </button>
          )}
        </p>
      ))}
      {writable &&
        (adding ? (
          <form
            className="mn-comment-form"
            onSubmit={(e) => {
              e.preventDefault();
              const t = text.trim();
              if (!t) return;
              void run
                .go(() => api.addComment(artifactId, anchor, quote, t), "Comment added.")
                .then((r) => {
                  if (!r.ok) return;
                  setText("");
                  setAdding(false);
                  onChange();
                });
            }}
          >
            <input
              aria-label="Comment"
              data-testid={`comment-input-${anchor}`}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button className="btn sm" data-testid={`comment-send-${anchor}`} disabled={!text.trim() || run.run.t === "sending"}>
              Add
            </button>
          </form>
        ) : (
          <button className="mn-link" data-testid={`comment-add-${anchor}`} onClick={() => setAdding(true)}>
            Comment
          </button>
        ))}
      <RunLine run={run.run} testid={`comment-status-${anchor}`} sending="Saving…" />
    </div>
  );
}
