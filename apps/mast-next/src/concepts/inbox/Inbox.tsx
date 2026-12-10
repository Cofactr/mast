import { DecisionActions } from "../../acting/DecisionActions";
import { PlanTicketEditor } from "../../acting/PlanTicketEditor";
import { clipWords } from "../../acting/parseRequest";
import { since } from "../../acting/visit";
import { RichText } from "../../acting/RichText";
import { memo, useEffect, useRef } from "react";
import { Icon } from "../../ui";
import { DecideLink, verbFor } from "../../decide";
import { MetricCard } from "../../cards2";
import { BEFORE_AFTER, DIFF_R1, DIFF_R2, EXCERPT_IMPL, PLAN_STEPS, type DFile } from "../common/data";
import { useItems, type Item, type Kind } from "./store";
import "./inbox.css";

export const KIND: Record<Kind, { label: string; icon: string; tone: string }> = {
  failure: { label: "Failure", icon: "alert", tone: "err" },
  approval: { label: "Approval", icon: "flag", tone: "gate" },
  review: { label: "Review", icon: "diff", tone: "run" },
  question: { label: "Question", icon: "spark", tone: "gate" },
  merge: { label: "Ready to merge", icon: "branch", tone: "ok" },
  release: { label: "Release", icon: "cube", tone: "ok" },
  stale: { label: "Long job", icon: "chart", tone: "idle" },
};

export function Diff({ files }: { files: DFile[] }) {
  return (
    <div className="ix-diff" data-testid="ctx-diff">
      {files.map((f) => (
        <div key={f.path}>
          <div className="ix-df">
            <code>{f.path}</code>
            <span className="add">+{f.add}</span>
            <span className="del">−{f.del}</span>
          </div>
          {f.lines.map((l, i) => (
            <div key={i} className={`ix-dl ${l.t}`}>
              <pre>
                {l.t === "add" ? "+ " : l.t === "del" ? "− " : "  "}
                {l.s}
              </pre>
              {l.note && (
                <div className="ix-note">
                  <Icon n="flag" />
                  {l.note}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
function BA() {
  return (
    <table className="ix-ba" data-testid="ctx-compare">
      <thead>
        <tr>
          <th />
          <th>Before</th>
          <th>After</th>
        </tr>
      </thead>
      <tbody>
        {BEFORE_AFTER.map(([k, b, a]) => (
          <tr key={k}>
            <td>{k}</td>
            <td>{b}</td>
            <td>
              <b>{a}</b>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Context({ it, w }: { it: Item; w: ReturnType<typeof useItems>["w"] }) {
  const round2 = it.id === "q-review-2";
  return (
    <div className="ix-ctx" data-testid="ctx">
      {it.kind === "review" && (
        <>
          <Diff files={round2 ? DIFF_R2 : DIFF_R1} />
          {w.standIn.metrics["run-tests"] && (
            <div className="ix-mini">
              <MetricCard m={w.standIn.metrics["run-tests"]} />
            </div>
          )}
          <Excerpt lines={round2 ? [{ who: "agent", text: "Renamed pick() to next_tab(). Tests 2860/2860." }] : EXCERPT_IMPL.slice(0, 1)} />
        </>
      )}
      {it.kind === "approval" && (
        <>
          <ul className="ix-plan">
            {PLAN_STEPS.map((s) => (
              <li key={s}>
                <Icon n="check" />
                {s}
              </li>
            ))}
          </ul>
          <Excerpt lines={[{ who: "agent", text: "Five chapters; no new dependencies. I will start with the tests card." }]} />
        </>
      )}
      {it.kind === "merge" && (
        <>
          <Diff files={DIFF_R1.slice(2)} />
          <div className="ix-mini">
            <MetricCard m={w.standIn.metrics.tests} />
          </div>
        </>
      )}
      {it.kind === "question" && (
        <Excerpt
          lines={
            it.ask?.project
              ? [
                  { who: "agent", text: it.sub },
                  { who: "agent", text: "I am waiting for your answer before I go on." },
                ]
              : [
                  { who: "agent", text: it.sub },
                  { who: "agent", text: "Either works; preview tabs are about 12 lines to remove later." },
                ]
          }
        />
      )}
      {it.kind === "failure" && (
        <>
          <div className="ix-mini">
            <MetricCard m={w.standIn.metrics.disk} />
          </div>
          <p className="ix-plain">Stopped by the disk guard at 50 GB free. 91 of 120 recordings were kept. Nothing was deleted.</p>
        </>
      )}
      {it.kind === "stale" && <Excerpt lines={[{ who: "agent", text: "scroll-500 done · stream-2k queued · recording 6 of 10" }]} />}
    </div>
  );
}
const Excerpt = ({ lines }: { lines: { who: string; text: string }[] }) => (
  <div className="ix-ex" data-testid="ctx-chat">
    {lines.map((l, i) => (
      <p key={i} className={l.who}>
        <b>{l.who === "you" ? "You" : "Agent"}</b>
        {l.text}
      </p>
    ))}
  </div>
);

function CardImpl({
  it,
  sel,
  open,
  armed,
  w,
  onSel,
  onAct,
  onToggle,
  onThread,
  extra,
}: {
  extra?: React.ReactNode;
  it: Item;
  sel: boolean;
  open: boolean;
  armed: string | null;
  w: ReturnType<typeof useItems>["w"];
  onSel: () => void;
  onAct: (k: string) => void;
  onToggle: () => void;
  onThread: () => void;
}) {
  const K = KIND[it.kind];
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (sel) ref.current?.scrollIntoView({ block: "nearest" });
  }, [sel]);
  return (
    <article
      ref={ref}
      className={`ix-card t-${K.tone}${sel ? " sel" : ""}${it.res ? " leaving" : ""}${it.res?.rule ? " auto" : ""}`}
      data-testid="inbox-item"
      tabIndex={-1}
      data-bare={it.ask?.bare ? "true" : undefined}
      data-id={it.id}
      data-kind={it.kind}
      aria-current={sel ? "true" : undefined}
      onClick={onSel}
      onFocus={(e) => e.target === e.currentTarget && onSel()}
    >
      <div className="ix-row">
        <span className="ix-k">
          <Icon n={K.icon} />
        </span>
        <div className="ix-main">
          <div className="ix-t">
            <span className="ix-kl">{K.label}</span>
            <h3 title={it.title}>
              {it.ask?.createdAt !== undefined && it.ask.createdAt > since && (
                <i className="mn-newdot" data-testid="new-dot" title="New since you were last here" />
              )}
              {it.ask?.bare ? clipWords(it.title, 130) : it.title}
            </h3>
          </div>
          {sel && !it.res && (
            <div className="mn-keys" data-testid="card-keys" aria-hidden="true">
              <kbd className="cc-kbd">v</kbd> evidence <kbd className="cc-kbd">o</kbd> chat <kbd className="cc-kbd">e</kbd> more{" "}
              <kbd className="cc-kbd">Enter</kbd> {verbFor(it.id)} in Mast
            </div>
          )}
          {[it.owner, it.age].filter(Boolean).length > 0 && (
            <div className="ix-src" data-testid="ix-src">
              {[it.owner, it.age].filter(Boolean).join(" · ")}
            </div>
          )}
          <div className="ix-s">
            {it.res ? (
              <>
                <b data-testid="item-res">{it.res.rule ? `auto-approved by rule ${it.res.rule}` : `${it.res.label} · by ${it.res.by}`}</b>
                {it.ask?.bare && !it.res.rule && (
                  <>
                    {" "}
                    <DecideLink askId={it.id} label="Undone? Decide in Mast" className="mn-link" />
                  </>
                )}
              </>
            ) : it.ask?.bare ? (
              <RichText text={it.sub} expanded={open} />
            ) : (
              it.sub
            )}
          </div>
          {it.note && !it.res && <div className="ix-rn">{it.note}</div>}
          {it.ask?.proposedTickets && !it.res && <PlanTicketEditor askId={it.id} proposal={it.ask.proposedTickets} proposalTurnId={it.ask.proposalTurnId} proposalError={it.ask.proposalError} feedbackPending={it.ask.planFeedbackPending} />}
          {extra}
        </div>
        {!it.res && (
          <div className="ix-acts">
            {it.ask?.proposedTickets ? null : it.ask?.bare || w.source === "next" ? (
              <DecisionActions askId={it.id} focused={sel} linkClass={sel ? "ix-b p" : "mn-link mn-quiet"} linkTestId={`decide-${it.id}`} />
            ) : (
              <DecideLink askId={it.id} className={sel ? "ix-b p" : "mn-link mn-quiet"} testid={`decide-${it.id}`} />
            )}
            <button
              className="ix-ib"
              aria-label="Expand"
              aria-expanded={open}
              data-testid={`expand-${it.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              <Icon n="chevron" className={open ? "open" : ""} />
            </button>
            <button
              className="ix-ib"
              aria-label="Open thread"
              title="Open thread (o)"
              onClick={(e) => {
                e.stopPropagation();
                onThread();
              }}
            >
              <Icon n="send" />
            </button>
          </div>
        )}
      </div>
      {open && !it.res && !it.ask?.bare && <Context it={it} w={w} />}
    </article>
  );
}

/** Re-render a card only when its own data or state changed; the handlers are rebuilt on every render and do not count. */
export const Card = memo(CardImpl, (a, b) => a.it === b.it && a.sel === b.sel && a.open === b.open && a.armed === b.armed && a.w === b.w);
