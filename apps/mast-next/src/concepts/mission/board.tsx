import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dots, HUES, VerbPill, type Hue } from "../../dots";
import { Icon } from "../../ui";
import { Deck, MetricCard } from "../../cards2";
import { resolveAsk } from "../../player";
import { bus, TAB } from "../../ctrl";
import { openAsks, store, summary, useWorld, type Agent, type Ask, type World } from "../../world";
import { useShell } from "./shellctx";
import { useDesign } from "../../design";
import { NowList, NowTimeline } from "./nowvariants";

/* ---------- ask card (Needs you) ---------- */
export function AskCard({ a, spot, inline = false }: { a: Ask; spot?: boolean; inline?: boolean }) {
  const [armed, setArmed] = useState<string | null>(null);
  const click = (k: string, danger?: boolean) => {
    if (danger && armed !== k) {
      setArmed(k);
      setTimeout(() => setArmed((c) => (c === k ? null : c)), 2500);
      return;
    }
    setArmed(null);
    resolveAsk(a.id, k);
  };
  const done = a.res;
  return (
    <article
      className={`ask${done ? " done" : ""}${spot ? " spot on" : ""}${inline ? " inline" : ""}`}
      data-testid="ask"
      data-ask={a.id}
      data-spot={a.id}
    >
      <header>
        <span className={`kchip ${a.kind === "Ready to merge" ? "ready" : a.kind === "Approval" ? "gate" : "q"}`}>{a.kind}</span>
        <span className="grow" />
        <span className="age">{a.age}</span>
      </header>
      <h5>{a.title}</h5>
      <p className="adet">{a.detail}</p>
      {!done ? (
        <div className="aopts" role="group" aria-label="Options">
          {a.options.map((o) => (
            <button
              key={o.key}
              className={`btn sm${o.primary ? " primary" : ""}${o.danger ? " danger" : ""}${armed === o.key ? " armed" : ""}`}
              data-testid={`ask-opt-${o.key}`}
              onClick={() => click(o.key, o.danger)}
            >
              {armed === o.key ? "Press again" : o.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="arec" data-testid="ask-recorded">
          <Icon n="check" />
          <span>
            <b>{done.label}</b> · {done.by.startsWith("rule:") ? `auto-approved by rule ${done.by.slice(5)}` : `decided by ${done.by}`}
          </span>
        </div>
      )}
      <div className="aown">{a.owner}</div>
    </article>
  );
}

/* ---------- status line ---------- */
export function StatusLine({ w, spot }: { w: World; spot: boolean }) {
  const s = summary(w);
  const { down } = useShell();
  const [sec, setSec] = useState(56);
  useEffect(() => {
    const t = setInterval(() => setSec((n) => (n <= 1 ? 120 : n - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className={`statusline${spot ? " spot on" : ""}`} data-testid="status-line" data-spot="status" role="status">
      <span>
        <b>{s.working}</b> of {s.total} agents working
      </span>
      <i>·</i>
      <span className={s.asks ? "gate" : "ok"}>
        <b>{s.asks}</b> {s.asks === 1 ? "ask" : "asks"} for you
      </span>
      <i>·</i>
      {down ? (
        <span className="err">engine unreachable</span>
      ) : (
        <span>
          disk <b>{s.disk}</b> GB free
        </span>
      )}
      <i>·</i>
      {s.release === "ready" ? <span className="run">release 123 ready</span> : <span>release 123 restart pending</span>}
      <i>·</i>
      <span className="dim">next: soak in {sec} s</span>
    </div>
  );
}

/* ---------- agents ---------- */
const PERM: Record<string, string> = { safe: "safe", auto: "auto", manual: "manual", bypass: "bypass", plan: "plan" };
const TOOLCHIPS = ["read", "grep", "bash", "search", "edit", "write"];
function Pips({ p, hue }: { p: { done: number; total: number }; hue: Hue }) {
  return (
    <div className="pips" style={{ ["--h" as string]: HUES[hue] }} aria-label={`${p.done} of ${p.total}`}>
      {Array.from({ length: p.total }, (_, i) => (
        <i key={i} className={i < p.done ? "on" : ""} />
      ))}
      <span className="pn">
        {p.done}/{p.total}
      </span>
    </div>
  );
}
export function AgentCard({ a, zoom, spot, onZoom }: { a: Agent; zoom: boolean; spot: boolean; onZoom: () => void }) {
  const { openTab } = useShell();
  const working = a.state === "working" || (a.state === "waiting" && !!a.pips);
  return (
    <article
      className={`agent st-${a.state} h-${a.hue}${zoom ? " zoom" : ""}${spot ? " spot on" : ""}`}
      data-testid="agent-card"
      data-agent={a.id}
      data-state={a.state}
      style={{ ["--h" as string]: HUES[a.hue] }}
    >
      <button className="ahead" onClick={onZoom} aria-expanded={zoom} aria-label={`${a.name}: ${zoom ? "collapse" : "expand"}`}>
        <span className="av">{a.name[0].toUpperCase()}</span>
        <span className="an">{a.name}</span>
        <span className="grow" />
        <span className={`perm ${a.perm}`}>{PERM[a.perm]}</span>
      </button>
      <div className="verb" data-testid="agent-verb">
        {a.state === "working" ? (
          <VerbPill verbs={a.verb} detail={a.detail} hue={a.hue} pattern={a.hue === "fir" ? "scan" : "equalizer"} />
        ) : (
          <span className="vtxt">
            {a.state === "needs" && <Icon n="flag" />}
            {a.verb}
          </span>
        )}
      </div>
      {a.sub && <div className="asub">{a.sub}</div>}
      {a.pips && <Pips p={a.pips} hue={a.hue} />}
      {zoom && (
        <div className="azoom" data-testid="agent-zoom">
          <div className="acols">
            <div>
              <h6>Sub-agents</h6>
              {a.subs.length ? (
                <ul className="subtree">
                  {a.subs.map((s) => (
                    <li key={s.name}>
                      <span className="tw">└</span>
                      <span className="dot run pulse" />
                      {s.name} · {s.verb}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">None right now</p>
              )}
              <h6>Conversations</h6>
              <ul className="conv">
                {a.conv.map((c) => (
                  <li key={c}>
                    <i />
                    {c}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h6>Tools used</h6>
              <div className="chips">
                {TOOLCHIPS.map((t) => (
                  <span key={t} className={`tchp${a.used.includes(t) ? " on" : ""}`}>
                    {t}
                  </span>
                ))}
              </div>
              <h6>Connected to</h6>
              <p className="muted">{a.tools.length ? a.tools.map((t) => t.replace("t-", "")).join(", ") : "nothing"}</p>
            </div>
          </div>
          <div className="ameta">
            started {a.started} · {a.calls} tool calls · {a.model}
            {a.syn ? " · synthetic" : ""}
            <span className="grow" />
            <button className="btn sm" onClick={() => openTab({ ...TAB.chat })}>
              Open chat
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

const TRIGGERS = [
  { h: "Triggers", items: [{ id: "trg-you", t: "You", s: "" }] },
  {
    h: "Events",
    items: [
      { id: "trg-pr", t: "pr-opened", s: "triggers review" },
      { id: "trg-ci", t: "ci-red", s: "triggers fix-ci" },
    ],
  },
  {
    h: "Schedules",
    items: [
      { id: "trg-soak", t: "soak-check", s: "in 56 s" },
      { id: "trg-nightly", t: "nightly-bench", s: "in 3 h" },
    ],
  },
  { h: "Webhooks", items: [{ id: "trg-hook", t: "github-hook", s: "" }] },
];
const TOOLS = [
  { h: "Boards", items: [{ id: "t-outline", t: "work outline", s: "11/24" }] },
  {
    h: "MCP servers",
    items: [
      { id: "t-mast", t: "mast-agent", s: "" },
      { id: "t-github", t: "github", s: "" },
      { id: "t-browser", t: "browser", s: "" },
      { id: "t-playwright", t: "playwright", s: "" },
    ],
  },
  {
    h: "Skills",
    items: [
      { id: "t-release", t: "release", s: "" },
      { id: "t-disk", t: "disk-cleanup", s: "" },
      { id: "t-talk", t: "talk-to-me", s: "" },
    ],
  },
];
interface Wire {
  d: string;
  hue: Hue;
  live: boolean;
  k: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}
export function Board({ w, zoomAll }: { w: World; zoomAll: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const [zoomed, setZoomed] = useState<Record<string, boolean>>({});
  const win = useShell().win;
  const sh = useShell();
  const agents = sh.lab.nowScope === "global" ? w.agents : w.agents.filter((a) => a.win === win);
  const isZoom = (a: Agent) => zoomAll || !!zoomed[a.id] || w.spot === `zoom:${a.id}`;
  const spotAgents = w.spot === "agents";
  const sig = agents.map((a) => `${a.id}${a.state}${isZoom(a) ? "z" : ""}${a.pips?.done ?? ""}${a.verb}`).join("|");
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const measure = () => {
      const rb = root.getBoundingClientRect();
      const pos = (sel: string, side: "l" | "r") => {
        const e = root.querySelector<HTMLElement>(sel);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return { x: (side === "r" ? b.right : b.left) - rb.left, y: b.top - rb.top + Math.min(22, b.height / 2) };
      };
      const out: Wire[] = [];
      for (const a of agents) {
        const to = pos(`[data-agent="${a.id}"]`, "l");
        const from = a.trig ? pos(`[data-trig="${a.trig}"]`, "r") : null;
        if (from && to && a.trig!.startsWith("trg-"))
          out.push({
            d: `M${from.x},${from.y} C${from.x + 40},${from.y} ${to.x - 40},${to.y} ${to.x},${to.y}`,
            hue: a.hue,
            live: a.state === "working",
            k: `${a.id}-in`,
            ax: from.x,
            ay: from.y,
            bx: to.x,
            by: to.y,
          });
        const ar = pos(`[data-agent="${a.id}"]`, "r");
        for (const t of a.tools) {
          const tt = pos(`[data-tool="${t}"]`, "l");
          if (ar && tt)
            out.push({
              d: `M${ar.x},${ar.y} C${ar.x + 40},${ar.y} ${tt.x - 40},${tt.y} ${tt.x},${tt.y}`,
              hue: a.hue,
              live: a.state === "working",
              k: `${a.id}-${t}`,
              ax: ar.x,
              ay: ar.y,
              bx: tt.x,
              by: tt.y,
            });
        }
      }
      setWires(out);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    const sc = root.closest(".nowmain");
    sc?.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      sc?.removeEventListener("scroll", measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, win]);
  const asks = openAsks(w).length;
  return (
    <div className="board" ref={ref} data-testid="board">
      <svg className="wires" aria-hidden="true">
        {wires.map((x) => (
          <g key={x.k} style={{ ["--h" as string]: HUES[x.hue] }}>
            <path className={`wire${x.live ? " live" : ""}`} d={x.d} />
            <circle cx={x.ax} cy={x.ay} r="2.6" />
            <circle cx={x.bx} cy={x.by} r="2.6" />
          </g>
        ))}
      </svg>
      <div className="bcol trig">
        <h3>Triggers</h3>
        {TRIGGERS.map((g) => (
          <div key={g.h}>
            {g.h !== "Triggers" && <h6>{g.h}</h6>}
            {g.items.map((it) => (
              <div key={it.id} data-trig={it.id} className={`bitem${it.id === "trg-you" && asks ? " you" : ""}`}>
                <b>{it.t}</b>
                {it.id === "trg-you" ? (
                  <small>
                    {asks} {asks === 1 ? "question" : "questions"}
                  </small>
                ) : (
                  it.s && <small>{it.s}</small>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className={`bcol agents${spotAgents ? " spot on" : ""}`} data-spot="agents">
        <h3>Agents</h3>
        {agents.map((a) => (
          <AgentCard
            key={a.id}
            a={a}
            zoom={isZoom(a)}
            spot={w.spot === `zoom:${a.id}`}
            onZoom={() => setZoomed((z) => ({ ...z, [a.id]: !z[a.id] }))}
          />
        ))}
      </div>
      <div className="bcol toolcol">
        <h3>Tools</h3>
        {TOOLS.map((g) => (
          <div key={g.h}>
            <h6>{g.h}</h6>
            {g.items.map((it) => (
              <div key={it.id} data-tool={it.id} className="bitem tool">
                <b>{it.t}</b>
                {it.s && <small>{it.s}</small>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function NowTab() {
  const w = useWorld();
  const dsn = useDesign();
  if (dsn.now === "list") return <NowList w={w} />;
  if (dsn.now === "timeline") return <NowTimeline w={w} />;
  return <NowBoard w={w} />;
}
function NowBoard({ w }: { w: World }) {
  const [zoomAll, setZoomAll] = useState(false);
  const { down } = useShell();
  const s = summary(w);
  const open = openAsks(w);
  const done = w.asks.filter((a) => a.res);
  return (
    <div className="now" data-testid="now-tab">
      <div className="nowmain">
        <div className="nowtop">
          <StatusLine w={w} spot={w.spot === "status"} />
          <div className="zoomctl" role="group" aria-label="Zoom">
            <button aria-pressed={!zoomAll} onClick={() => setZoomAll(false)} data-testid="zoom-overview">
              Overview
            </button>
            <button aria-pressed={zoomAll} onClick={() => setZoomAll(true)} data-testid="zoom-detail">
              Detail
            </button>
          </div>
        </div>
        <div className="metrics">
          {["disk", "tests", "soak", "tokens"].map((k) => w.metrics[k] && <MetricCard key={k} m={w.metrics[k]} spot={w.spot === k} />)}
        </div>
        <Board w={w} zoomAll={zoomAll} />
        <div className="eventtail" data-testid="event-tail">
          <h3>
            Event tail<span className="cnt">{w.events.length}</span>
          </h3>
          {w.events.slice(0, 6).map((e) => (
            <div key={e.id} className={`ev ${e.kind}`}>
              <time>{e.t}</time>
              <span>{e.kind}</span>
              <span>{e.text}</span>
            </div>
          ))}
        </div>
      </div>
      <aside className="needs" aria-label="Needs you">
        <div className={`needsh${w.spot === "asks" ? " spot on" : ""}`} data-spot="asks">
          <h3>Needs you</h3>
          <span className={`cnt${open.length ? " on" : ""}`} data-testid="needs-count">
            {open.length}
          </span>
        </div>
        <div className={`needslist${w.spot === "asks" ? " spot on" : ""}`}>
          {open.length === 0 && (
            <div className="empty">
              <Dots pattern="check" cols={9} rows={9} h={30} hue="clover" />
              <p>Nothing needs you.</p>
            </div>
          )}
          {open.map((a) => (
            <AskCard key={a.id} a={a} spot={w.spot === a.id} />
          ))}
        </div>
        <div className={`relcard${w.spot === "release" ? " spot on" : ""}`} data-spot="release" data-testid="release-card">
          <h3>{w.release.title}</h3>
          <Deck steps={w.release.steps} compact />
          <div className="relact">
            <button
              className={`btn${w.release.restart === "ready" ? " primary" : ""}`}
              disabled={w.release.restart !== "ready" || down}
              data-testid="restart-btn"
              onClick={() => {
                store.mutate((x) => {
                  x.release.restart = "pending";
                });
                bus.toast("Restart queued (simulated: the prototype never restarts anything)");
              }}
            >
              {w.release.restart === "ready" ? "Restart Mast to pick it up" : "Restart queued"}
            </button>
          </div>
        </div>
        {done.length > 0 && (
          <div className="decided">
            <h6>Decided · {done.length}</h6>
            {done.map((a) => (
              <div key={a.id} className="drow">
                <Icon n="check" />
                <span>{a.title}</span>
                <b>{a.res!.label}</b>
                <em>{a.res!.by.startsWith("rule:") ? "rule" : "you"}</em>
              </div>
            ))}
          </div>
        )}
        {s.asks === 0 && null}
      </aside>
    </div>
  );
}
