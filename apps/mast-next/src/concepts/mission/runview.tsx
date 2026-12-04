import { useState } from "react";
import { Dots, HUES, VerbPill, type Hue } from "../../dots";
import { Icon } from "../../ui";
import { AskCard } from "./board";
import { Deck, MetricCard } from "../../cards2";
import { resolveAsk, player } from "../../player";
import { WORKFLOWS, NODE_H, NODE_W, type Kind, type WEdge, type WorkflowDef } from "../../workflows";
import { useWorld, type NS, type Panel, type Run, type World } from "../../world";
import { useShell } from "./shellctx";
import { bus } from "../../ctrl";

const KIND_ICON: Record<Kind, string> = {
  agent: "spark",
  gate: "flag",
  review: "diff",
  code: "code",
  fanout: "tree",
  wait: "restart",
  end: "check",
};
const NS_LABEL: Record<NS, string> = {
  pending: "pending",
  running: "running",
  waiting: "waiting for you",
  done: "done",
  failed: "rejected",
  auto: "auto-approved by rule",
  stopped: "stopped by guard",
};
const NS_HUE: Record<NS, Hue> = {
  pending: "silicon",
  running: "cobalt",
  waiting: "bromine",
  done: "clover",
  failed: "cadmium",
  auto: "fir",
  stopped: "cadmium",
};

/* ---------- workflow graph ---------- */
function edgePath(d: WorkflowDef, e: WEdge) {
  const a = d.nodes.find((n) => n.id === e.from)!,
    b = d.nodes.find((n) => n.id === e.to)!;
  if (e.loop) {
    const depth = e.arc || 70;
    const sameRow = Math.abs(a.y - b.y) < 8;
    const ax = a.x + NODE_W / 2,
      ay = a.y + NODE_H,
      bx = b.x + NODE_W / 2,
      by = b.y + NODE_H;
    const dy = Math.max(ay, by) + (sameRow ? depth - NODE_H : depth);
    return { p: `M${ax},${ay} C${ax},${dy} ${bx},${dy} ${bx},${by}`, lx: (ax + bx) / 2, ly: dy - (sameRow ? 14 : 20) };
  }
  const x1 = a.x + NODE_W,
    y1 = a.y + NODE_H / 2,
    x2 = b.x,
    y2 = b.y + NODE_H / 2;
  const vertical = Math.abs(a.x - b.x) < 10;
  if (vertical) {
    const ax = a.x + NODE_W / 2,
      bx = b.x + NODE_W / 2;
    const down = b.y > a.y;
    return { p: `M${ax},${down ? a.y + NODE_H : a.y} L${bx},${down ? b.y : b.y + NODE_H}`, lx: ax + 6, ly: (a.y + b.y) / 2 + NODE_H / 2 };
  }
  const mx = (x1 + x2) / 2;
  return { p: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, lx: mx, ly: (y1 + y2) / 2 - 6 };
}
export function WorkflowGraph({
  def,
  run,
  sel,
  onSel,
}: {
  def: WorkflowDef;
  run?: Run;
  sel?: string | null;
  onSel?: (id: string) => void;
}) {
  const ns = (id: string): NS => run?.ns[id] ?? "pending";
  return (
    <div className="wgraph" style={{ width: def.w, height: def.h }} data-testid="graph" data-run={run?.id}>
      <svg width={def.w} height={def.h} aria-hidden="true">
        <defs>
          <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
          </marker>
        </defs>
        {def.edges.map((e, i) => {
          const g = edgePath(def, e);
          const live = run && (ns(e.from) === "done" || ns(e.from) === "auto") && (ns(e.to) === "running" || ns(e.to) === "waiting");
          const taken = run && ns(e.from) !== "pending" && ns(e.to) !== "pending" && (ns(e.from) === "done" || ns(e.from) === "auto");
          const loops = e.loop && run ? (run.loops[e.from === "review" ? "review" : e.from === "release" ? "coord" : e.from] ?? 0) : 0;
          const fired = e.loop && loops > 0;
          return (
            <g
              key={i}
              className={`wedge${live ? " live" : ""}${taken ? " taken" : ""}${e.loop ? " loop" : ""}${fired ? " fired" : ""}`}
              data-testid={e.loop ? "loop-edge" : undefined}
              data-loops={e.loop ? loops : undefined}
            >
              <path d={g.p} markerEnd="url(#arr)" />
              {(e.on || e.loop) && (
                <text x={g.lx} y={g.ly} textAnchor="middle">
                  {e.loop ? (def.id === "pipeline" ? `${e.on} · ${loops}/${e.loop.cap}` : e.on) : e.on}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {def.nodes.map((n) => {
        const s = ns(n.id);
        const cur = run?.cur === n.id;
        return (
          <button
            key={n.id}
            className={`wnode k-${n.kind} ns-${s}${cur ? " cur" : ""}${sel === n.id ? " sel" : ""}`}
            style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H, ["--h" as string]: HUES[NS_HUE[s]] }}
            onClick={() => onSel?.(n.id)}
            data-testid={`node-${n.id}`}
            data-state={s}
            aria-label={`${n.title}: ${NS_LABEL[s]}`}
          >
            <span className="nk">
              <Icon n={KIND_ICON[n.kind]} />
            </span>
            <span className="nt">
              <b>{n.title}</b>
              <small>
                {s === "running" ? (
                  <>
                    <Dots pattern="equalizer" cols={5} rows={3} h={8} hue="cobalt" mask="rect" className="mini" /> running
                  </>
                ) : n.note && s === "pending" ? (
                  n.note
                ) : (
                  NS_LABEL[s]
                )}
              </small>
            </span>
            {s === "done" && (
              <span className="nchk">
                <Icon n="check" />
              </span>
            )}
            {s === "auto" && (
              <span className="nchk rule" title="Resolved by a rule you wrote">
                rule
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- review ---------- */
const DIFF = [
  { n: 41, t: " ", s: "function open(t: TabSpec, o: { preview?: boolean } = {}) {" },
  { n: 42, t: "-", s: "  const i = tabs.findIndex((x) => x.id === t.id);" },
  { n: 43, t: "+", s: "  const hit = tabs.find((x) => x.id === t.id);", c: true },
  { n: 44, t: "+", s: "  if (hit) return pick(hit);" },
  { n: 45, t: "+", s: "  if (lab.preview && o.preview) return replacePreview(t);" },
  { n: 46, t: " ", s: "  append(t);" },
];
export function ReviewPanel({
  round = 1,
  state = "open",
  comment,
  onDecide,
  standalone = false,
}: {
  round?: number;
  state?: "open" | "changes" | "approved";
  comment?: string;
  onDecide: (k: "approve" | "changes") => void;
  standalone?: boolean;
}) {
  const [mine, setMine] = useState<string[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [gh, setGh] = useState(false);
  const { toast } = useShell();
  const decide = (k: "approve" | "changes") => {
    if (gh) toast(`Would post “${k === "approve" ? "Approved" : "Changes requested"}” to GitHub (simulated)`);
    onDecide(k);
  };
  return (
    <div className={`review st-${state}`} data-testid="review-panel" data-state={state}>
      <div className="rvh">
        <span className="mono">src/Shell.tsx</span>
        <span className="rvs">+9 −1</span>
        <span className="grow" />
        <span className="rvr">round {round}</span>
      </div>
      <div className="rvd">
        {DIFF.map((l) => (
          <div key={l.n}>
            <div className={`rl ${l.t === "+" ? "add" : l.t === "-" ? "del" : ""}`}>
              <button
                className="gut"
                aria-label={`Comment on line ${l.n}`}
                onClick={() => setDraft(draft === String(l.n) ? null : String(l.n))}
              >
                {l.n}
              </button>
              <span className="sg">{l.t}</span>
              <code>{l.s}</code>
            </div>
            {l.c && comment && (
              <div className="rcm">
                <span className="rav">M</span>
                <div>
                  <b>You</b>
                  <p>{comment}</p>
                </div>
              </div>
            )}
            {mine.length > 0 &&
              l.n === 44 &&
              mine.map((m, i) => (
                <div className="rcm" key={i}>
                  <span className="rav">M</span>
                  <div>
                    <b>You</b>
                    <p>{m}</p>
                  </div>
                </div>
              ))}
            {draft === String(l.n) && (
              <div className="rdraft">
                <textarea
                  autoFocus
                  placeholder="Leave a comment…"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  data-testid="review-draft"
                />
                <div>
                  <button className="btn sm" onClick={() => setDraft(null)}>
                    Cancel
                  </button>
                  <button
                    className="btn sm primary"
                    disabled={!text.trim()}
                    onClick={() => {
                      setMine([...mine, text.trim()]);
                      setText("");
                      setDraft(null);
                    }}
                  >
                    Comment
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="rvf">
        {state === "open" ? (
          <>
            <label className="gh">
              <input type="checkbox" checked={gh} onChange={(e) => setGh(e.target.checked)} />
              Also post to GitHub <small>(optional)</small>
            </label>
            <span className="grow" />
            <button className="btn" data-testid="review-changes" onClick={() => decide("changes")}>
              Request changes
            </button>
            <button className="btn primary" data-testid="review-approve" onClick={() => decide("approve")}>
              Approve
            </button>
          </>
        ) : (
          <span className={`mini ${state === "approved" ? "ok" : "gate"}`}>
            <Icon n={state === "approved" ? "check" : "flag"} />
            {state === "approved" ? "Approved" : "Changes requested"}
            {standalone ? "" : " by you"}
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------- panels ---------- */
const active = (p: Panel, w: World): boolean =>
  p.k === "agent"
    ? p.state === "working"
    : p.k === "gate"
      ? !w.asks.find((a) => a.id === p.ask)?.res
      : p.k === "review"
        ? p.state === "open"
        : p.k === "deck"
          ? !p.steps.every((s) => s.state === "done")
          : p.k === "metrics";
const title = (p: Panel) => (p.k === "metrics" ? "Metrics" : p.title);
function PanelView({ p, w, runId }: { p: Panel; w: World; runId: string }) {
  switch (p.k) {
    case "agent":
      return (
        <div className="pcard agentp">
          <header>
            <h5>{p.title}</h5>
            {p.state === "working" ? (
              <VerbPill verbs={p.verbs} hue={p.hue} big />
            ) : (
              <span className="mini ok">
                <Icon n="check" />
                done
              </span>
            )}
          </header>
          {p.pips && (
            <div className="pips" style={{ ["--h" as string]: HUES[p.hue] }}>
              {Array.from({ length: p.pips.total }, (_, i) => (
                <i key={i} className={i < p.pips!.done ? "on" : ""} />
              ))}
              <span className="pn">
                {p.pips.done}/{p.pips.total}
              </span>
            </div>
          )}
          {p.summary && <p className="psum">{p.summary}</p>}
        </div>
      );
    case "gate": {
      const a = w.asks.find((x) => x.id === p.ask);
      return a ? (
        <AskCard a={a} inline />
      ) : (
        <div className="pcard">
          <h5>{p.title}</h5>
          <p className="psum">{p.detail}</p>
        </div>
      );
    }
    case "review": {
      const askId = `q-review-${p.round}`;
      const has = w.asks.some((a) => a.id === askId);
      return (
        <ReviewPanel
          round={p.round}
          state={p.state}
          comment={p.comment}
          onDecide={(k) => {
            if (has) resolveAsk(askId, k);
            else bus.toast("Recorded (simulated)");
          }}
        />
      );
    }
    case "deck":
      return (
        <Deck
          title={p.title}
          steps={p.steps}
          plain={p.plain}
          options={p.options}
          onOption={p.plain ? (k) => resolveAsk("q-bench", k) : undefined}
        />
      );
    case "metrics":
      return <div className="pmetrics">{p.metrics.map((k) => w.metrics[k] && <MetricCard key={k} m={w.metrics[k]} />)}</div>;
    case "note":
      return (
        <div className="pcard">
          <h5>{p.title}</h5>
          <p className="psum">{p.text}</p>
        </div>
      );
    default:
      return null;
  }
  void runId;
}
export function RunView({ runId }: { runId: string }) {
  const w = useWorld();
  const run = w.runs[runId];
  const [sel, setSel] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { down } = useShell();
  if (!run)
    return (
      <div className="empty big">
        <p>This run is not in the current demo data.</p>
      </div>
    );
  const def = WORKFLOWS[run.wf];
  const list = [...run.panels].reverse();
  const node = def.nodes.find((n) => n.id === sel);
  const verb =
    run.state === "queued"
      ? "Queued"
      : run.state === "running"
        ? run.cur
          ? `Running ${def.nodes.find((n) => n.id === run.cur)?.title ?? ""}`
          : "Running"
        : run.state === "waiting"
          ? "Waiting for you"
          : run.state === "done"
            ? "Done"
            : run.state === "stopped"
              ? "Stopped safely"
              : "Failed";
  return (
    <div className="runview" data-testid="run-view" data-run-state={run.state}>
      <header className="runh">
        <div>
          <span className="eyebrow">Workflow run · {def.title}</span>
          <h2>{run.title}</h2>
        </div>
        <span className="grow" />
        {run.state === "running" ? (
          <VerbPill verbs={[verb]} hue="cobalt" big testid="run-verb" />
        ) : (
          <span
            className={`schip ${run.state === "done" ? "ok" : run.state === "waiting" ? "gate" : run.state === "stopped" || run.state === "failed" ? "err" : "run"}`}
            data-testid="run-state"
          >
            <Icon n={run.state === "done" ? "check" : run.state === "waiting" ? "flag" : "alert"} />
            {verb}
          </span>
        )}
        <span className="rmeta">
          started {run.started} · {run.elapsed}
        </span>
        {(run.wf === "pipeline" || run.wf === "work-outline" || run.wf === "bench") && (
          <button
            className="btn sm"
            onClick={() => player.live(run.wf === "pipeline" ? "pipeline" : run.wf === "work-outline" ? "coordinator" : "bench")}
            disabled={down}
            data-testid="run-live"
            title="Replays this run in free mode; you answer the gates"
          >
            Replay, you answer the gates
          </button>
        )}
      </header>
      <div className="gwrap">
        <WorkflowGraph def={def} run={run} sel={sel} onSel={(id) => setSel(sel === id ? null : id)} />
      </div>
      {node && (
        <div className="ninsp">
          <b>{node.title}</b>
          <span className="mono">{node.kind}</span>
          <span>state: {NS_LABEL[run.ns[node.id] ?? "pending"]}</span>
          {node.note && <span>{node.note}</span>}
        </div>
      )}
      <div className="panels">
        {list.length === 0 && (
          <div className="empty">
            <p>Nothing has run yet.</p>
          </div>
        )}
        {list.map((p, i) => {
          const act = i === 0 || active(p, w) || open[p.id];
          return act ? (
            <div key={p.id} className="panel enter" data-testid={`panel-${p.k}`}>
              <PanelView p={p} w={w} runId={runId} />
            </div>
          ) : (
            <button key={p.id} className="pline" onClick={() => setOpen({ ...open, [p.id]: true })} data-testid="panel-collapsed">
              <Icon n={p.k === "review" && p.state === "changes" ? "flag" : "check"} />
              <span>{title(p)}</span>
              <small>
                {p.k === "agent"
                  ? p.summary
                  : p.k === "deck"
                    ? `${p.steps.filter((s) => s.state === "done").length}/${p.steps.length} steps`
                    : p.k === "review"
                      ? p.state === "approved"
                        ? "approved"
                        : "changes requested"
                      : p.k === "gate"
                        ? "decided"
                        : ""}
              </small>
              <Icon n="chevron" className="chev" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
