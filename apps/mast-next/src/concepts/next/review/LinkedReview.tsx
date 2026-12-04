import { useEffect, useMemo, useState } from "react";
import { engineApi } from "../../../api/engine";
import { transport, useBridge } from "../../../api/bridge";
import type { ReviewEvidence, ReviewFile } from "../../../api/contract";

type Line = { old?: string; next?: string; kind: "same" | "added" | "removed" | "hunk"; oldNumber?: number; newNumber?: number };
function compare(oldText: string, newText: string): Line[] {
  const a = oldText.split("\n"),
    b = newText.split("\n");
  if (a.length * b.length > 1_000_000) return [];
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const lines: Line[] = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ old: a[i++], next: b[j++], kind: "same" });
    } else if (j < b.length && (i === a.length || table[i][j + 1] >= table[i + 1][j])) lines.push({ next: b[j++], kind: "added" });
    else lines.push({ old: a[i++], kind: "removed" });
  }
  let oldNumber = 0,
    newNumber = 0;
  for (const line of lines) {
    if (line.old !== undefined) line.oldNumber = ++oldNumber;
    if (line.next !== undefined) line.newNumber = ++newNumber;
  }
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind !== "same") for (let i = Math.max(0, index - 3); i <= Math.min(lines.length - 1, index + 3); i++) keep.add(i);
  });
  const hunks: Line[] = [];
  let previous = -2;
  for (const index of [...keep].sort((a, b) => a - b)) {
    if (index !== previous + 1) hunks.push({ kind: "hunk" });
    hunks.push(lines[index]);
    previous = index;
  }
  return hunks;
}

function ReviewContent({ chatId, reference }: { chatId: string; reference: string }) {
  const { snapshot } = useBridge();
  const [review, setReview] = useState<ReviewEvidence | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [since, setSince] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<ReviewFile | null>(null);
  const [split, setSplit] = useState(false);
  const [draftLine, setDraftLine] = useState(1);
  const [draftSide, setDraftSide] = useState<"left" | "right">("right");
  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setReview(null);
    setError(null);
    setPath(null);
    setFile(null);
    engineApi.getReview(chatId, reference, since).then(
      (value) => {
        if (active) setReview(value);
      },
      (reason) => {
        if (active) setError(String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [chatId, reference, since, refresh]);
  useEffect(() => {
    if (!path || !review || since) return;
    let active = true;
    setFile(null);
    engineApi.getReviewFile(chatId, reference, path, review.diff.checksum).then(
      (value) => {
        if (active) setFile(value);
      },
      (reason) => {
        if (active) setError(String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [chatId, reference, path, review, since]);
  const lines = useMemo(() => (file && !file.stale && !file.binary ? compare(file.oldText ?? "", file.newText ?? "") : []), [file]);
  const tooLarge = !!file && (file.oldText ?? "").split("\n").length * (file.newText ?? "").split("\n").length > 1_000_000;
  return (
    <section className="mn-evs" data-testid="linked-review">
      <h4>Code review</h4>
      {error && <p role="alert">{error}</p>}
      {!review && !error && <p>Loading review…</p>}
      {review && (
        <>
          <p>
            {review.target.label} · {review.target.baseBranch} ← {review.target.headBranch}
          </p>
          {review.pr && (
            <p>
              PR: {review.pr.state} · CI: {review.pr.ciStatus} · Review: {review.pr.reviewDecision ?? review.pr.myReviewState}
            </p>
          )}
          {review.threads === null && review.target.prUrl && <p>Review comments are unavailable.</p>}
          {review.threads?.map((thread) => (
            <div key={thread.id}>
              <b>
                {thread.path}
                {thread.line ? `:${thread.line}` : ""}
                {thread.resolved ? " · resolved" : ""}
                {thread.outdated ? " · outdated" : ""}
              </b>
              {thread.comments.map((comment) => (
                <p key={comment.id}>
                  {comment.author}: {comment.body}
                </p>
              ))}
            </div>
          ))}
          {review.drafts?.map((draft) => (
            <p key={draft.id}>
              Draft · {draft.anchor.file}:{draft.anchor.endLine}: {draft.body}
            </p>
          ))}
          {review.target.prUrl && <p>Submit reviews and verdicts in Mast.</p>}
          {review.state?.reviewedHead && <p>Last reviewed: {review.state.reviewedHead.slice(0, 7)}</p>}
          {review.state?.reviewedHead && (
            <button onClick={() => setSince(!since)}>{since ? "All changes" : "Changes since your last review"}</button>
          )}
          {review.diff.truncated && <p>Diff is incomplete.</p>}
          <ul>
            {review.diff.files.map((item) => (
              <li key={item.path}>
                <button onClick={() => setPath(item.path)}>{item.path}</button> +{item.additions} −{item.deletions}
                {review.state?.viewedFiles.includes(item.path) ? " · viewed" : ""}
              </li>
            ))}
          </ul>
          {since && (
            <details>
              <summary>Show changes since your last review</summary>
              <pre>{review.diff.patch || "No patch available."}</pre>
            </details>
          )}
          {path && since && <p>The patch above contains all files changed since your last review.</p>}
          {path && !since && (
            <>
              <h4>{path}</h4>
              {!file ? (
                <p>Loading file…</p>
              ) : file.stale ? (
                <p>The diff changed. Reopen this review.</p>
              ) : file.binary ? (
                <p>Binary file.</p>
              ) : (
                <>
                  {file.truncated && <p>File contents are truncated.</p>}
                  {tooLarge && <p>This file is too large to compare here. Open it in Mast.</p>}
                  <button onClick={() => setSplit(!split)}>{split ? "Unified" : "Split"}</button>
                  {split ? (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", overflow: "auto" }}>
                      {lines.map((line, index) => (
                        <div key={index} style={{ display: "contents" }}>
                          <pre>{line.kind === "hunk" ? "@@" : `${line.oldNumber ?? ""} ${line.old ?? ""}`}</pre>
                          <pre>{line.kind === "hunk" ? "@@" : `${line.newNumber ?? ""} ${line.next ?? ""}`}</pre>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <pre>
                      {lines.map((line, index) => (
                        <span key={index}>
                          {line.kind === "hunk"
                            ? "@@"
                            : `${line.oldNumber ?? ""} ${line.newNumber ?? ""} ${line.kind === "same" ? " " : line.kind === "added" ? "+" : "-"}${line.next ?? line.old}`}
                          {"\n"}
                        </span>
                      ))}
                    </pre>
                  )}
                  {review.target.prUrl && (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        setSaving(true);
                        setError(null);
                        engineApi
                          .addReviewDraft({
                            chatId,
                            reference,
                            path,
                            checksum: review.diff.checksum,
                            line: draftLine,
                            side: draftSide,
                            body: draftBody,
                          })
                          .then(
                            () => {
                              setDraftBody("");
                              setRefresh((value) => value + 1);
                            },
                            (reason) => setError(String(reason)),
                          )
                          .finally(() => setSaving(false));
                      }}
                    >
                      <label>
                        Side{" "}
                        <select value={draftSide} onChange={(event) => setDraftSide(event.target.value as "left" | "right")}>
                          <option value="right">New</option>
                          <option value="left">Old</option>
                        </select>
                      </label>{" "}
                      <label>
                        Line{" "}
                        <input type="number" min={1} value={draftLine} onChange={(event) => setDraftLine(Number(event.target.value))} />
                      </label>{" "}
                      <label>
                        Comment <textarea value={draftBody} onChange={(event) => setDraftBody(event.target.value)} />
                      </label>{" "}
                      <button disabled={snapshot.readOnly || saving || !draftBody.trim()}>Save draft</button>
                      {snapshot.readOnly && <span> Read-only is on.</span>}
                    </form>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

export function LinkedReview({ decisionId }: { decisionId: string }) {
  const { snapshot } = useBridge();
  const decision = snapshot.decisions.find((item) => item.id === decisionId);
  const item = snapshot.items.find((item) => item.id === decision?.itemId);
  const link = decision?.links.find((link) => link.target.type === "pr" || link.target.type === "diff");
  const reference =
    (link?.target.type === "pr" ? link.target.url : link?.target.type === "diff" ? link.target.branch : undefined) ??
    item?.externalReferences.find((ref) => ref.kind === "pr")?.url;
  if (transport.api !== engineApi || !decision?.chatId || !reference) return null;
  return <ReviewContent key={`${decision.chatId}:${reference}`} chatId={decision.chatId} reference={reference} />;
}
