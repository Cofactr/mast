import { useState } from "react";
import { Dots, VerbPill } from "../../dots";
import { Icon } from "../../ui";
import { MetricCard, Deck } from "../../cards2";
import { resolveAsk } from "../../player";
import { summary, type World } from "../../world";
import { BEFORE_AFTER, PLAN_STEPS } from "../common/data";

export interface CardRef {
  k: "status" | "metric" | "deck" | "workers" | "questions" | "report" | "compare" | "plan" | "review";
  ref?: string;
}
const chip = (t: string, tone = "idle") => <span className={`cx-chip ${tone}`}>{t}</span>;

export function Card({ c, w, onWalk }: { c: CardRef; w: World; onWalk: () => void }) {
  switch (c.k) {
    case "status":
      return <StatusCard w={w} />;
    case "metric":
      return w.metrics[c.ref ?? ""] ? (
        <div className="cx-metric">
          <MetricCard m={w.metrics[c.ref ?? ""]} />
        </div>
      ) : null;
    case "deck": {
      const steps =
        c.ref === "pipe"
          ? (w.runs["r-pipe"]?.panels.find((p) => p.k === "deck" && p.id === "p-rel") as { steps: never[] } | undefined)?.steps
          : w.release.steps;
      return steps ? (
        <div className="cx-deck">
          <Deck title={c.ref === "pipe" ? "Release 123" : w.release.title} steps={steps} />
        </div>
      ) : null;
    }
    case "workers":
      return <WorkersCard w={w} />;
    case "questions":
      return <Questions ids={(c.ref ?? "").split(",")} w={w} />;
    case "review":
      return <Questions ids={[c.ref ?? ""]} w={w} walk={onWalk} />;
    case "report":
      return <Report w={w} id={c.ref ?? "a-coord"} />;
    case "compare":
      return <Compare />;
    case "plan":
      return <Plan />;
  }
}
function StatusCard({ w }: { w: World }) {
  const s = summary(w);
  const idle = w.agents.filter((a) => a.state === "idle").length;
  const waiting = w.agents.filter((a) => a.state === "waiting").length;
  return (
    <section className="cx-card cx-status" data-testid="card-status">
      <header>
        <span className={`cx-lamp ${s.lamp}`} />
        {chip(s.release === "ready" ? "Release ready" : "Working", "ok")}
        <b>{s.asks} asks for you</b>
        <span className="grow" />
        <small>as of 14:12 · synthetic</small>
      </header>
      <div className="cx-tiles">
        <div>
          <label>Release</label>
          <b>123</b>
          <span>ready to restart</span>
        </div>
        <div>
          <label>Asks</label>
          <b>{s.asks}</b>
          <span>waiting on you</span>
        </div>
        <div>
          <label>Workers</label>
          <b>
            {s.working - waiting}
            <small> / {s.total}</small>
          </b>
          <span>
            {waiting} waiting · {idle} idle
          </span>
        </div>
        <div>
          <label>Disk free</label>
          <b>
            {s.disk}
            <small> GB</small>
          </b>
          <span>guard at 50 GB</span>
        </div>
      </div>
    </section>
  );
}
function WorkersCard({ w }: { w: World }) {
  return (
    <section className="cx-card" data-testid="card-workers">
      <header>
        <b>Workers</b>
        {chip(`${w.agents.filter((a) => a.state === "working").length} working`, "run")}
      </header>
      {w.agents.map((a) => (
        <div key={a.id} className="cx-wr">
          <span className="cx-wn">{a.name}</span>
          {a.state === "working" ? <VerbPill verbs={a.verb} hue={a.hue} still /> : <span className={`cx-st ${a.state}`}>{a.verb}</span>}
          <span className="grow" />
          {a.pips && (
            <span className="cx-pips">
              <i style={{ width: `${(a.pips.done / a.pips.total) * 100}%` }} />
            </span>
          )}
          <small>{a.pips ? `${a.pips.done}/${a.pips.total}` : a.model}</small>
        </div>
      ))}
    </section>
  );
}
function Questions({ ids, w, walk }: { ids: string[]; w: World; walk?: () => void }) {
  const [armed, setArmed] = useState<string | null>(null);
  return (
    <section className="cx-card" data-testid="card-questions">
      <header>
        <b>{walk ? "Review" : "Needs you"}</b>
        {chip(`${ids.filter((i) => w.asks.find((a) => a.id === i && !a.res)).length} open`, "gate")}
      </header>
      {ids.map((id) => {
        const a = w.asks.find((x) => x.id === id);
        if (!a) return null;
        return (
          <div key={id} className="cx-q" data-ask={id} data-testid={`ask-${id}`}>
            <div className="cx-qt">
              {a.title}
              <small>
                {a.owner} · {a.age}
              </small>
            </div>
            <div className="cx-qd">{a.detail}</div>
            {a.res ? (
              <div className="cx-rec" data-testid="ask-recorded">
                <Icon n="check" />
                {a.res.label} · {a.res.by.startsWith("rule:") ? `auto-approved by rule ${a.res.by.slice(5)}` : `by ${a.res.by}`}
              </div>
            ) : (
              <div className="cx-opts">
                {a.options.map((o, n) => {
                  const d = !!o.danger || o.key === "reject";
                  const k = `${id}:${o.key}`;
                  return (
                    <button
                      key={o.key}
                      data-testid={`opt-${id}-${o.key}`}
                      className={`cx-o${o.primary ? " p" : ""}${d ? " d" : ""}${armed === k ? " armed" : ""}`}
                      onClick={() => {
                        if (o.key === "diff") return walk?.();
                        if (d && armed !== k) return setArmed(k);
                        resolveAsk(id, o.key);
                      }}
                    >
                      {armed === k ? "Press again to confirm" : o.label}
                      <kbd className="cc-kbd">{n + 1}</kbd>
                    </button>
                  );
                })}
                {walk && (
                  <button className="cx-o w" data-testid="open-walk" onClick={walk}>
                    <Icon n="tree" />
                    Walk through the diff
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
function Report({ w, id }: { w: World; id: string }) {
  const a = w.agents.find((x) => x.id === id);
  if (!a) return null;
  return (
    <section className="cx-card" data-testid="card-report">
      <header>
        <b>{a.name}</b>
        {chip(a.state === "working" ? "working" : a.state === "needs" ? "needs you" : a.state, a.state === "working" ? "run" : "idle")}
        <span className="grow" />
        <small>
          {a.model} · {a.calls} calls · {a.started}
        </small>
      </header>
      <div className="cx-kv">
        <label>Doing</label>
        <span>
          {a.verb}
          {a.sub ? ` · ${a.sub}` : ""}
        </span>
        <label>Sub-agents</label>
        <span>{a.subs.length ? a.subs.map((s) => `${s.name} (${s.verb})`).join(", ") : "none"}</span>
        <label>Tools used</label>
        <span>{a.used.join(", ") || "—"}</span>
      </div>
    </section>
  );
}
function Compare() {
  return (
    <section className="cx-card" data-testid="card-compare">
      <header>
        <b>Before / after</b>
        {chip("release 122 → 123", "ok")}
      </header>
      <table className="cx-ba">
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
    </section>
  );
}
function Plan() {
  return (
    <section className="cx-card" data-testid="card-plan">
      <header>
        <b>Plan</b>
        {chip("5 steps", "idle")}
      </header>
      <ol className="cx-plan">
        {PLAN_STEPS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </section>
  );
}
export { Dots };
