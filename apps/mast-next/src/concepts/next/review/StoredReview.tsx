import { useEffect, useMemo, useRef, useState } from "react";
import { nextApi } from "../../../api/engine";
import { useDomain } from "../../../api/domain";
import { DecideLink, mastLink } from "../../../decide";
import type { DiffFile } from "../../../api/generated/DiffFile";
import type { Finding } from "../../../api/generated/Finding";
import type { Ask } from "../../../world";
import { FINDINGS, PR_DIFF, type EvKind } from "../evidence/data";

type TicketDiff = { files: DiffFile[]; truncated: boolean };
function numberedLines(file: DiffFile) {
  let number = 0;
  return file.lines.map((line) => {
    if (line.kind === "hunk") number = Number(/\+(\d+)/.exec(line.text)?.[1] ?? 0);
    const current = line.kind === "addition" || line.kind === "context" ? number++ : null;
    return { ...line, number: current };
  });
}
export function StoredReview({ ask, close, kind }: { ask: Ask; close: () => void; kind: EvKind }) {
  const world = useDomain();
  const snapshot = ask.project ? world.core.projects[ask.project] : undefined;
  const records = useMemo(() => snapshot?.evidence.filter((entry) => entry.ticketId === ask.ticket) ?? [], [snapshot?.evidence, ask.ticket]);
  const standInEvidence = world.source !== "next" ? world.standIn.evidence(ask.id) ?? { diff: PR_DIFF, findings: FINDINGS } : null;
  const findings = useMemo(() => world.source === "next"
    ? records.flatMap((entry) => entry.details?.kind === "findings" ? entry.details.findings : [])
    : (standInEvidence?.findings ?? []).map((finding) => ({ id: finding.id, file: finding.file, line: finding.line, text: finding.text })),
  [world.source, records, standInEvidence]);
  const matchingReviews = useMemo(() => snapshot?.reviews.filter((review) => review.ticketId === ask.ticket && (ask.round == null || review.round === ask.round)) ?? [], [snapshot?.reviews, ask.ticket, ask.round]);
  const review = matchingReviews.length === 1 ? matchingReviews[0] : undefined;
  const pullRequest = useMemo(() => snapshot?.tickets.find((ticket) => ticket.id === ask.ticket)?.pullRequest, [snapshot?.tickets, ask.ticket]);
  const [diff, setDiff] = useState<TicketDiff | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const [standInDrafts, setStandInDrafts] = useState<{ id: string; path: string; line: number; text: string }[]>([]);
  const drafts = world.source === "next" ? review?.drafts ?? [] : standInDrafts;
  const saveDraft = async (draft: { id: string; path: string; line: number; text: string }, remove: boolean) => {
    if (world.source !== "next") {
      setStandInDrafts((current) => remove ? current.filter((entry) => entry.id !== draft.id) : [...current, draft]);
      return true;
    }
    if (!review) { setError("A review is required to save a draft."); return false; }
    try { await nextApi.itemAction({ type: "setReviewDraft", reviewId: review.id, draft, delete: remove, operationId: crypto.randomUUID() }); return true; }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save draft"); return false; }
  };
  const [commentLine, setCommentLine] = useState<number | null>(null);
  const [commentText, setCommentText] = useState("");
  const [postBody, setPostBody] = useState("");
  const [postEvent, setPostEvent] = useState<"COMMENT" | "APPROVE" | "REQUEST_CHANGES">("COMMENT");
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState("");
  const operation = useRef<string | null>(null);
  const checkout = useMemo(() => snapshot?.runs.find((run) => run.id === snapshot.asks.find((entry) => entry.id === ask.id)?.runId)?.checkout, [snapshot?.runs, snapshot?.asks, ask.id]);
  useEffect(() => {
    if (world.source !== "next") {
      const kinds = { ctx: "context", add: "addition", del: "deletion", hunk: "hunk" } as const;
      setDiff({ files: (standInEvidence?.diff ?? []).map((file) => ({ path: file.path, additions: file.add, deletions: file.del, lines: file.lines.map((line) => ({ kind: kinds[line.t], text: line.s, note: line.note ?? null })) })), truncated: false });
      return;
    }
    if (!ask.project || !ask.ticket) { setDiff({ files: [], truncated: false }); return; }
    let active = true; setDiff(null); setError("");
    void nextApi.ticketDiff(ask.project, ask.id).then((value) => { if (active) setDiff(value); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "Diff unavailable"); });
    return () => { active = false; };
  }, [ask.id, ask.project, ask.ticket, checkout?.path, checkout?.baseCommit, world.source]);
  const files = diff?.files ?? [];
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).matches("input, textarea, select") || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === "j" || event.key === "k") { event.preventDefault(); event.stopImmediatePropagation(); setSelected((value) => Math.max(0, Math.min(files.length - 1, value + (event.key === "j" ? 1 : -1)))); }
    };
    window.addEventListener("keydown", onKey, true); return () => window.removeEventListener("keydown", onKey, true);
  }, [files.length]);
  const file = files[selected];
  const lines = useMemo(() => file ? numberedLines(file) : [], [file]);
  const draftsByLine = useMemo(() => {
    const result = new Map<number, typeof drafts>();
    for (const draft of drafts) if (draft.path === file?.path) { const group = result.get(draft.line) ?? []; group.push(draft); result.set(draft.line, group); }
    return result;
  }, [drafts, file]);
  const { general, fileFindings, findingsByLine } = useMemo(() => {
    const paths = new Set(files.map((entry) => entry.path));
    const lineNumbers = new Set(lines.map((line) => line.number));
    const general: Finding[] = [], fileFindings: Finding[] = [];
    const findingsByLine = new Map<number, Finding[]>();
    for (const finding of findings) {
      if (!finding.file || !paths.has(finding.file)) general.push(finding);
      else if (finding.file === file?.path) {
        if (finding.line != null && lineNumbers.has(finding.line)) {
          const group = findingsByLine.get(finding.line) ?? []; group.push(finding); findingsByLine.set(finding.line, group);
        }
        else fileFindings.push(finding);
      }
    }
    return { general, fileFindings, findingsByLine };
  }, [files, file, lines, findings]);
  const reviewerOutcome = useMemo(() => review?.reviewer?.chatId && snapshot?.nodeExecutions.find((execution) => execution.chat?.chatId === review.reviewer?.chatId && execution.outcome)?.outcome, [review?.reviewer?.chatId, snapshot?.nodeExecutions]);
  const postReview = async () => {
    if (!review || !ask.project || !postBody.trim() || operation.current) return;
    operation.current = crypto.randomUUID(); setPosting(true); setPostError("");
    try { await nextApi.postReview({ projectId: ask.project, reviewId: review.id, event: postEvent, body: postBody, operationId: operation.current }); }
    catch (reason) { setPostError(reason instanceof Error ? reason.message : "Review posting failed"); }
    finally { setPosting(false); }
  };
  const checks = useMemo(() => records.filter((entry) => entry.details?.kind === "ci" || entry.details?.kind === "tests"), [records]);
  return <div className="mn-cr-root" data-testid="evidence-pane" data-kind={kind}>
    <header className="mn-cr-header"><div><h2>{ask.title}</h2>{pullRequest?.url && <a href={pullRequest.url}>PR #{pullRequest.number}</a>}</div><div className="mn-cr-actions"><DecideLink askId={ask.id} className="btn primary" testid="ev-decide" full /><button onClick={close}>Close</button></div></header>
    <div className="mn-cr-content" data-testid="evidence-body">
      <aside className="mn-cr-files" aria-label="Files"><h3>Files</h3>{diff && files.length === 0 && <p>No diff yet</p>}{files.map((entry, index) => <div key={entry.path} className={index === selected ? "mn-cr-file mn-cr-selected" : "mn-cr-file"}><button onClick={() => setSelected(index)}>{entry.path}</button><span>+{entry.additions} −{entry.deletions}</span></div>)}</aside>
      <div className="mn-cr-diff" role="region" aria-label="Diff" data-testid="ev-diff">
        {error && <p role="alert">{error}</p>}{diff?.truncated && <p>Diff too large: <a href={mastLink(ask.id) ?? undefined}>open in Mast</a></p>}
        {file && <><div className="mn-cr-filehead" data-testid="review-file-header"><strong>{file.path}</strong></div>{lines.map((line, index) => <div key={index}><div className="mn-cr-line" data-testid={line.number == null ? undefined : `review-line-${line.number}`} tabIndex={line.number == null ? undefined : 0} onClick={() => { if (line.number != null) { setCommentLine(line.number); setCommentText(""); } }}><span>{line.number}</span><code>{line.text}</code></div>{(line.number == null ? [] : findingsByLine.get(line.number) ?? []).map((finding) => <div className="mn-cr-note" key={finding.id}><strong>Finding</strong> {finding.text}</div>)}{line.number != null && (draftsByLine.get(line.number) ?? []).map((draft, draftIndex) => <div className="mn-cr-note" key={draftIndex}><strong>Draft</strong> {draft.text}<button onClick={() => void saveDraft(draft, true)}>Delete</button></div>)}{line.number != null && commentLine === line.number && <div className="mn-cr-editor"><label>Comment on line {line.number}<textarea aria-label="Comment" value={commentText} onChange={(event) => setCommentText(event.target.value)} /></label><button data-testid="review-save" onClick={() => { if (commentText.trim()) void saveDraft({ id: crypto.randomUUID(), path: file.path, line: line.number!, text: commentText.trim() }, false).then((saved) => { if (saved) setCommentLine(null); }); }}>Save comment</button><button onClick={() => setCommentLine(null)}>Cancel</button></div>}</div>)}{fileFindings.map((finding) => <div className="mn-cr-note" key={finding.id}>{finding.line != null && `${finding.line}: `}{finding.text}</div>)}</>}
        {findings.length === 0 && <p>No findings</p>}{general.length > 0 && <section><h3>General</h3>{general.map((finding) => <p key={finding.id}>{finding.file && `${finding.file}${finding.line != null ? `:${finding.line}` : ""}: `}{finding.text}</p>)}</section>}
        {reviewerOutcome && <p>Reviewer outcome: {reviewerOutcome}</p>}
        {matchingReviews.map((entry) => <section key={entry.id}><h3>{entry.title}</h3><p>{entry.state}</p>{entry.comments.map((comment) => <p key={comment.id}>{comment.text}</p>)}{entry.post && <><p>{entry.post.event}: {entry.post.body}</p>{entry.post.githubReviewUrl ? <a href={entry.post.githubReviewUrl}>Posted review</a> : <p>{entry.post.githubReviewId ? "Posted to GitHub" : entry.post.error ?? "Posting outcome unknown"}</p>}</>}</section>)}
        {checks.map((entry) => (entry.details?.kind === "ci" || entry.details?.kind === "tests") && <section key={entry.id} data-testid={entry.details.kind === "ci" ? "ev-ci" : "ev-tests"}><h3>{entry.title}</h3><table><tbody>{entry.details.rows.map((row, index) => <tr key={index}>{row.cells.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody></table></section>)}
        {review && pullRequest?.url && !review.post && <section aria-label="Post review to GitHub"><label>Review outcome <select value={postEvent} disabled={posting || operation.current !== null} onChange={(event) => setPostEvent(event.target.value as typeof postEvent)}><option value="COMMENT">Comment</option><option value="APPROVE">Approve</option><option value="REQUEST_CHANGES">Request changes</option></select></label><label>Review comment<textarea value={postBody} disabled={posting || operation.current !== null} onChange={(event) => setPostBody(event.target.value)} /></label><button disabled={!postBody.trim() || posting || operation.current !== null} onClick={() => void postReview()}>Post to GitHub</button>{postError && <p role="alert">{postError}</p>}</section>}
      </div>
    </div>
    {drafts.length > 0 && <footer className="mn-cr-submit">{drafts.length} draft comments</footer>}
  </div>;
}
