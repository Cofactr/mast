import { useEffect, useRef, useState } from "react";
import { nextApi } from "../../../api/engine";
import { useDomain } from "../../../api/domain";
import { DecideLink, mastLink } from "../../../decide";
import type { DiffFile } from "../../../api/generated/DiffFile";
import type { Finding } from "../../../api/generated/Finding";
import type { Ask } from "../../../world";
import type { EvKind } from "../evidence/data";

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
  const records = snapshot?.evidence.filter((entry) => entry.ticketId === ask.ticket) ?? [];
  const findings = records.flatMap((entry) => entry.details?.kind === "findings" ? entry.details.findings : []);
  const matchingReviews = snapshot?.reviews.filter((review) => review.ticketId === ask.ticket && (ask.round == null || review.round === ask.round)) ?? [];
  const review = matchingReviews.length === 1 ? matchingReviews[0] : undefined;
  const pullRequest = snapshot?.tickets.find((ticket) => ticket.id === ask.ticket)?.pullRequest;
  const [diff, setDiff] = useState<TicketDiff | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const [postBody, setPostBody] = useState("");
  const [postEvent, setPostEvent] = useState<"COMMENT" | "APPROVE" | "REQUEST_CHANGES">("COMMENT");
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState("");
  const operation = useRef<string | null>(null);
  const checkout = snapshot?.runs.find((run) => run.id === snapshot.asks.find((entry) => entry.id === ask.id)?.runId)?.checkout;
  useEffect(() => {
    if (world.source !== "next") {
      const stored = records.find((entry) => entry.details?.kind === "diff")?.details;
      setDiff({ files: stored?.kind === "diff" ? stored.files : [], truncated: false });
      return;
    }
    if (!ask.project || !ask.ticket) { setDiff({ files: [], truncated: false }); return; }
    let active = true; setDiff(null); setError("");
    void nextApi.ticketDiff(ask.project, ask.ticket).then((value) => { if (active) setDiff(value); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "Diff unavailable"); });
    return () => { active = false; };
  }, [ask.project, ask.ticket, checkout?.path, checkout?.baseCommit, world.source]);
  const files = diff?.files ?? [];
  const file = files[selected];
  const lines = file ? numberedLines(file) : [];
  const anchored = (finding: Finding) => finding.file === file?.path && finding.line != null && lines.some((line) => line.number === finding.line);
  const general = findings.filter((finding) => !finding.file || !files.some((entry) => entry.path === finding.file));
  const fileFindings = findings.filter((finding) => finding.file === file?.path && !anchored(finding));
  const reviewerOutcome = review?.reviewer?.chatId && snapshot?.nodeExecutions.find((execution) => execution.chat?.chatId === review.reviewer?.chatId && execution.outcome)?.outcome;
  const postReview = async () => {
    if (!review || !ask.project || !postBody.trim() || operation.current) return;
    operation.current = crypto.randomUUID(); setPosting(true); setPostError("");
    try { await nextApi.postReview({ projectId: ask.project, reviewId: review.id, event: postEvent, body: postBody, operationId: operation.current }); }
    catch (reason) { setPostError(reason instanceof Error ? reason.message : "Review posting failed"); }
    finally { setPosting(false); }
  };
  const checks = records.filter((entry) => entry.details?.kind === "ci" || entry.details?.kind === "tests");
  return <div className="mn-cr-root" data-testid="evidence-pane" data-kind={kind}>
    <header className="mn-cr-header"><div><h2>{ask.title}</h2>{pullRequest?.url && <a href={pullRequest.url}>PR #{pullRequest.number}</a>}</div><div className="mn-cr-actions"><DecideLink askId={ask.id} className="btn primary" testid="ev-decide" full /><button onClick={close}>Close</button></div></header>
    <div className="mn-cr-content" data-testid="evidence-body">
      <aside className="mn-cr-files" aria-label="Files"><h3>Files</h3>{diff && files.length === 0 && <p>No diff yet</p>}{files.map((entry, index) => <div key={entry.path} className={index === selected ? "mn-cr-file mn-cr-selected" : "mn-cr-file"}><button onClick={() => setSelected(index)}>{entry.path}</button><span>+{entry.additions} −{entry.deletions}</span></div>)}</aside>
      <div className="mn-cr-diff" role="region" aria-label="Diff" data-testid="ev-diff">
        {error && <p role="alert">{error}</p>}{diff?.truncated && <p>Diff too large: <a href={mastLink(ask.id) ?? undefined}>open in Mast</a></p>}
        {file && <><div className="mn-cr-filehead" data-testid="review-file-header"><strong>{file.path}</strong></div>{lines.map((line, index) => <div key={index}><div className="mn-cr-line"><span>{line.number}</span><code>{line.text}</code></div>{findings.filter((finding) => anchored(finding) && finding.line === line.number).map((finding) => <div className="mn-cr-note" key={finding.id}><strong>Finding</strong> {finding.text}</div>)}</div>)}{fileFindings.map((finding) => <div className="mn-cr-note" key={finding.id}>{finding.line != null && `${finding.line}: `}{finding.text}</div>)}</>}
        {findings.length === 0 && <p>No findings</p>}{general.length > 0 && <section><h3>General</h3>{general.map((finding) => <p key={finding.id}>{finding.file && `${finding.file}${finding.line != null ? `:${finding.line}` : ""}: `}{finding.text}</p>)}</section>}
        {reviewerOutcome && <p>Reviewer outcome: {reviewerOutcome}</p>}
        {matchingReviews.map((entry) => <section key={entry.id}><h3>{entry.title}</h3><p>{entry.state}</p>{entry.comments.map((comment) => <p key={comment.id}>{comment.text}</p>)}{entry.post && <><p>{entry.post.event}: {entry.post.body}</p>{entry.post.githubReviewUrl && <a href={entry.post.githubReviewUrl}>Posted review</a>}{entry.post.error && <p>{entry.post.error}</p>}</>}</section>)}
        {checks.map((entry) => (entry.details?.kind === "ci" || entry.details?.kind === "tests") && <section key={entry.id} data-testid={entry.details.kind === "ci" ? "ev-ci" : "ev-tests"}><h3>{entry.title}</h3><table><tbody>{entry.details.rows.map((row, index) => <tr key={index}>{row.cells.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody></table></section>)}
        {review && pullRequest?.url && !review.post && <section aria-label="Post review to GitHub"><label>Review outcome <select value={postEvent} disabled={posting || operation.current !== null} onChange={(event) => setPostEvent(event.target.value as typeof postEvent)}><option value="COMMENT">Comment</option><option value="APPROVE">Approve</option><option value="REQUEST_CHANGES">Request changes</option></select></label><label>Review comment<textarea value={postBody} disabled={posting || operation.current !== null} onChange={(event) => setPostBody(event.target.value)} /></label><button disabled={!postBody.trim() || posting || operation.current !== null} onClick={() => void postReview()}>Post to GitHub</button>{postError && <p role="alert">{postError}</p>}</section>}
      </div>
    </div>
  </div>;
}
