import { useEffect, useRef, useState } from "react";
import { nextApi } from "../../../api/engine";
import { resolveAsk } from "../../../player";
import { DecideLink } from "../../../decide";
import { type Ask } from "../../../world";
import { useWf } from "../wf/store";
import { reviewWorkflow } from "./workflow";
import { itemOf } from "../proj/sim";
import { projectOf, useDomain } from "../../../api/domain";
import type { EvKind } from "../evidence/data";
import "./review.css";

type Comment = { id: number; file: number; start: number; end: number; text: string };
type Finding = { file: number; line: number; text: string };
const findings: Finding[] = [
  { file: 0, line: 8, text: "The printer can be null before the request completes." },
  { file: 0, line: 14, text: "Name this value for the printer it represents." },
];
const files = [
  "src/printer/PrinterOfflineTile.tsx",
  "src/printer/PrinterStatus.tsx",
  "src/printer/usePrinter.ts",
  "src/printer/types.ts",
  "src/printer/formatLastSeen.ts",
  "src/printer/PrinterOfflineTile.test.tsx",
  "src/dashboard/Dashboard.tsx",
];
const samples = [
  [
    'import { usePrinter } from "./usePrinter";',
    'import { PrinterStatus } from "./PrinterStatus";',
    "",
    "export function PrinterOfflineTile() {",
    "  const { printer, loading } = usePrinter();",
    "  if (loading) return <p>Loading printer…</p>;",
    "",
    "  const offline = !printer.online;",
    "  return (",
    '    <section aria-label="Printer status">',
    "      <h2>Printer status</h2>",
    "      {offline && <p>Printer offline</p>}",
    "      {printer && (() => {",
    "        const item = printer;",
    "        return <PrinterStatus printer={item} />;",
    "      })()}",
    "    </section>",
    "  );",
    "}",
  ],
  [
    'import type { Printer } from "./types";',
    "",
    "export function PrinterStatus({ printer }: { printer: Printer }) {",
    "  return <div>{printer.name} · {printer.lastSeen}</div>;",
    "}",
  ],
  [
    'import { useEffect, useState } from "react";',
    'import type { Printer } from "./types";',
    "",
    "export function usePrinter() {",
    "  const [printer, setPrinter] = useState<Printer | null>(null);",
    "  const [loading, setLoading] = useState(true);",
    "  useEffect(() => {",
    '    fetch("/api/printer").then((response) => response.json()).then(setPrinter).finally(() => setLoading(false));',
    "  }, []);",
    "  return { printer, loading };",
    "}",
  ],
  ["export interface Printer {", "  id: string;", "  name: string;", "  online: boolean;", "  lastSeen: string;", "}"],
  [
    "export function formatLastSeen(time: string) {",
    '  return new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(new Date(time));',
    "}",
  ],
  [
    'import { render, screen } from "@testing-library/react";',
    'import { PrinterOfflineTile } from "./PrinterOfflineTile";',
    "",
    'test("shows printer status", () => {',
    "  render(<PrinterOfflineTile />);",
    '  expect(screen.getByLabelText("Printer status")).toBeVisible();',
    "});",
  ],
  [
    'import { PrinterOfflineTile } from "../printer/PrinterOfflineTile";',
    "",
    "export function Dashboard() {",
    "  return <main><PrinterOfflineTile /></main>;",
    "}",
  ],
];
const initialViewed = [false, true, true, true, false, false, false];
const storageKey = (ask: Ask) => `mn-review-${ask.project ?? "project"}-${ask.ticket ?? ask.id}`;
function readComments(ask: Ask): Comment[] {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey(ask)) || "[]");
  } catch {
    return [];
  }
}
export function Review({ ask, close, kind }: { ask: Ask; close: () => void; kind: EvKind }) {
  const round2 = (ask.round ?? 1) > 1;
  const [file, setFile] = useState(0);
  const [viewed, setViewed] = useState(initialViewed);
  const [split, setSplit] = useState(false);
  const [changesOnly, setChangesOnly] = useState(round2);
  const [prior] = useState<Comment[]>(() => (round2 ? readComments(ask) : []));
  const [comments, setComments] = useState<Comment[]>(() => (round2 ? [] : readComments(ask)));
  const [status, setStatus] = useState<Record<number, "accepted" | "dismissed">>({});
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [focused, setFocused] = useState(1);
  const [postBody, setPostBody] = useState("");
  const [postEvent, setPostEvent] = useState<"COMMENT" | "APPROVE" | "REQUEST_CHANGES">("COMMENT");
  const [postError, setPostError] = useState("");
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const operation = useRef<string | null>(null);
  const workflows = useWf();
  const world = useDomain();
  const project = ask.project ? projectOf(world, ask.project) : undefined;
  const workflow = project ? workflows.docs[project.workflowDoc]?.good : undefined;
  const item = ask.project && ask.ticket ? itemOf(world, ask.project, ask.ticket) : undefined;
  const { position, reviewer } = reviewWorkflow(ask, workflow);
  const snapshot = ask.project ? world.core.projects[ask.project] : undefined;
  const matchingReviews = snapshot?.reviews.filter((review) => review.ticketId === ask.ticket && (ask.round == null || review.round === ask.round)) ?? [];
  const storedReview = matchingReviews.length === 1 ? matchingReviews[0] : undefined;
  const pullRequest = snapshot?.tickets.find((ticket) => ticket.id === storedReview?.ticketId)?.pullRequest;
  const postReview = async () => {
    if (!storedReview || !ask.project || !pullRequest?.url || !postBody.trim() || posting || operation.current) return;
    operation.current = crypto.randomUUID();
    setPosting(true); setPostError("");
    try {
      await nextApi.postReview({ projectId: ask.project, reviewId: storedReview.id, event: postEvent, body: postBody, operationId: operation.current });
      setPosted(true);
    } catch (error) { setPostError(error instanceof Error ? error.message : "Review posting failed."); }
    finally { setPosting(false); }
  };
  useEffect(() => {
    if (!round2) sessionStorage.setItem(storageKey(ask), JSON.stringify(comments));
  }, [ask, comments]);
  const submit = (_key: "approve" | "changes") => {
    resolveAsk(ask.id);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).matches("input, textarea, select") || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!["j", "k", "n", "p", "c", "a", "r"].includes(key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === "j" || key === "k") setFile((f) => Math.max(0, Math.min(files.length - 1, f + (key === "j" ? 1 : -1))));
      if (key === "c") {
        setSelection([focused, focused]);
        setEditing(null);
        setText("");
      }
      if (key === "a") submit("approve");
      if (key === "r") submit("changes");
      if (key === "n" || key === "p") {
        const all = Array.from(document.querySelectorAll<HTMLElement>("[data-review-comment]"));
        if (all.length) {
          const index = all.indexOf(document.activeElement as HTMLElement);
          all[(index + (key === "n" ? 1 : all.length - 1)) % all.length].focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const save = () => {
    if (!selection || !text.trim()) return;
    setComments((current) =>
      editing === null
        ? [...current, { id: Date.now(), file, start: Math.min(...selection), end: Math.max(...selection), text: text.trim() }]
        : current.map((c) => (c.id === editing ? { ...c, text: text.trim() } : c)),
    );
    setSelection(null);
    setText("");
    setEditing(null);
  };
  const visibleLines = samples[file]
    .map((line, index) => ({
      line:
        round2 && file === 0 && index === 7
          ? "  const offline = !printer?.online;"
          : round2 && file === 0 && index === 8
            ? "  if (!printer) return <p>Printer unavailable.</p>;"
            : line,
      number: index + 1,
    }))
    .filter(({ number }) => !changesOnly || (file === 0 && number >= 6 && number <= 10) || (file === 2 && number >= 7 && number <= 9));
  return (
    <div className="mn-cr-root" data-testid="evidence-pane" data-kind={kind}>
      <header className="mn-cr-header">
        <div>
          <h2>
            {item?.title ?? ask.title} <span>{ask.ticket}</span>
          </h2>
          <p>
            <span data-testid={position === "before-pr" ? "ev-branch" : "ev-pr"}>
              {position === "before-pr" ? "Branch review, no PR yet" : `PR #${item?.pr ?? 480} · ${ask.ticket?.toLowerCase()}-worker`}
            </span>
          </p>
        </div>
        <div className="mn-cr-actions">
          <DecideLink askId={ask.id} className="btn primary" testid="ev-decide" full />
          <button onClick={close}>Close</button>
        </div>
      </header>
      <div className="mn-cr-toolbar">
        {round2 ? <span>Review round 2</span> : <span />}
        {round2 && (
          <div>
            <button aria-pressed={changesOnly} onClick={() => setChangesOnly(true)}>
              Changes since your last review
            </button>
            <button aria-pressed={!changesOnly} onClick={() => setChangesOnly(false)}>
              Full diff
            </button>
          </div>
        )}
        <div>
          <button aria-pressed={!split} onClick={() => setSplit(false)}>
            Unified
          </button>
          <button aria-pressed={split} onClick={() => setSplit(true)}>
            Split
          </button>
        </div>
      </div>
      <div className="mn-cr-content" data-testid="evidence-body">
        <aside className="mn-cr-files" aria-label="Files">
          <h3>
            Files{" "}
            <span>
              {viewed.filter(Boolean).length} of {files.length} viewed
            </span>
          </h3>
          {files.map((name, i) => (
            <div key={name} className={file === i ? "mn-cr-file mn-cr-selected" : "mn-cr-file"}>
              <input
                aria-label={`Viewed ${name}`}
                type="checkbox"
                checked={viewed[i]}
                onChange={() => setViewed((v) => v.map((x, n) => (n === i ? !x : x)))}
              />
              <button onClick={() => setFile(i)}>
                {name.split("/").pop()}
                <small>{name.slice(0, name.lastIndexOf("/"))}</small>
              </button>
              <span>
                +{samples[i].length} −{i + 1}
              </span>
            </div>
          ))}
        </aside>
        <div className="mn-cr-diff" role="region" aria-label="Diff">
          <div className="mn-cr-filehead" data-testid="review-file-header">
            <strong>{files[file]}</strong>
            <span>
              +{samples[file].length} −{file + 1}
            </span>
          </div>
          {reviewer !== "human" && !round2 && (
            <p className="mn-cr-agent">Agent review: 2 findings, {Object.values(status).filter((s) => s === "accepted").length} accepted</p>
          )}
          {round2 && changesOnly && prior.length > 0 && (
            <div className="mn-cr-prior">
              <strong>Previous comments</strong>
              {prior.map((comment, index) => (
                <div className="mn-cr-note" data-review-comment tabIndex={0} key={comment.id}>
                  <strong>{index < 2 ? "Resolved" : "Still open"}</strong>
                  <p>{comment.text}</p>
                  {index >= 2 && <p>Worker: Should this also cover an unavailable printer?</p>}
                </div>
              ))}
            </div>
          )}
          {visibleLines.length === 0 && <p className="mn-cr-empty">No changes in this file since your last review.</p>}
          {visibleLines.map(({ line, number }) => (
            <div key={number}>
              <div
                className={`mn-cr-line${split ? " mn-cr-split" : ""}`}
                data-testid={`review-line-${number}`}
                tabIndex={0}
                onFocus={() => setFocused(number)}
                onMouseDown={() => {
                  setFocused(number);
                  setSelection([number, number]);
                }}
                onMouseEnter={(e) => {
                  if (e.buttons === 1) setSelection((s) => (s ? [s[0], number] : null));
                }}
                onMouseUp={() => {
                  setEditing(null);
                  setText("");
                }}
              >
                {split && (
                  <div className="mn-cr-before">{round2 && file === 0 && number === 8 ? "−   const offline = !printer.online;" : ""}</div>
                )}
                <span>{number}</span>
                <code>+ {line || " "}</code>
              </div>
              {reviewer !== "human" &&
                !round2 &&
                findings.map(
                  (finding, i) =>
                    finding.file === file &&
                    finding.line === number &&
                    status[i] !== "dismissed" && (
                      <div className="mn-cr-note" key={i}>
                        <strong>Agent finding</strong> {finding.text}{" "}
                        {status[i] === "accepted" ? (
                          <span>Accepted</span>
                        ) : (
                          <>
                            <button
                              data-testid={`finding-accept-${i}`}
                              onClick={() => {
                                setComments((c) => [...c, { id: Date.now(), file, start: number, end: number, text: finding.text }]);
                                setStatus((s) => ({ ...s, [i]: "accepted" }));
                              }}
                            >
                              Accept
                            </button>
                            <button onClick={() => setStatus((s) => ({ ...s, [i]: "dismissed" }))}>Dismiss</button>
                          </>
                        )}
                      </div>
                    ),
                )}
              {[...(!changesOnly ? prior : []), ...comments]
                .filter((c) => c.file === file && c.end === number)
                .map((comment) => (
                  <div className="mn-cr-note" tabIndex={0} data-review-comment key={comment.id}>
                    <strong>{prior.includes(comment) ? (prior.indexOf(comment) < 2 ? "Resolved" : "Still open") : "Draft"}</strong>
                    <p>{comment.text}</p>
                    {prior.includes(comment) ? (
                      prior.indexOf(comment) >= 2 && <p>Worker: Should this also cover an unavailable printer?</p>
                    ) : (
                      <>
                        <button
                          onClick={() => {
                            setSelection([comment.start, comment.end]);
                            setEditing(comment.id);
                            setText(comment.text);
                          }}
                        >
                          Edit
                        </button>
                        <button onClick={() => setComments((c) => c.filter((x) => x.id !== comment.id))}>Delete</button>
                      </>
                    )}
                  </div>
                ))}
              {selection && Math.max(...selection) === number && (
                <div className="mn-cr-editor">
                  <label>
                    Comment on{" "}
                    {selection[0] === selection[1] ? `line ${selection[0]}` : `lines ${Math.min(...selection)}–${Math.max(...selection)}`}
                    <textarea aria-label="Comment" value={text} onChange={(e) => setText(e.target.value)} />
                  </label>
                  <button data-testid="review-save" onClick={save}>
                    Save comment
                  </button>
                  <button onClick={() => setSelection(null)}>Cancel</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <footer className="mn-cr-submit">
        <span>
          {comments.length} draft {comments.length === 1 ? "comment" : "comments"}
        </span>
        <span className="mut">Drafts stay in this window. Send them from Mast.</span>
        {storedReview && pullRequest?.url && (
          <section aria-label="Post review to GitHub">
            <p>Post a review to {pullRequest.url}</p>
            {storedReview.post ? <p>{storedReview.post.githubReviewId ? "Posted to GitHub." : storedReview.post.error ?? "Posting outcome is unknown. Check GitHub."}</p> : <>
              <label>Review outcome <select aria-label="GitHub review outcome" value={postEvent} disabled={posting || posted || operation.current !== null} onChange={(event) => setPostEvent(event.target.value as typeof postEvent)}><option value="COMMENT">Comment</option><option value="APPROVE">Approve</option><option value="REQUEST_CHANGES">Request changes</option></select></label>
              <label>Review comment<textarea aria-label="Review comment for GitHub" value={postBody} disabled={posting || posted || operation.current !== null} onChange={(event) => setPostBody(event.target.value)} /></label>
              <button disabled={!postBody.trim() || posting || posted || operation.current !== null} onClick={() => void postReview()}>Post to GitHub</button>
              {posted && <p>Posted to GitHub.</p>}
              {postError && <p role="alert">{postError}</p>}
            </>}
          </section>
        )}
      </footer>
    </div>
  );
}
