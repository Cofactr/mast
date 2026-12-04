import { useState } from "react";
import { Icon } from "../../ui";
import { VerbPill, HUES } from "../../dots";
import { Deck, MetricCard } from "../../cards2";
import { AskCard, StatusLine } from "./board";
import { bus } from "../../ctrl";
import { store, openAsks, type Agent, type World } from "../../world";
import { useShell } from "./shellctx";

const group = (w: World, agents: Agent[]) => ({
  needs: agents.filter((a) => a.state === "needs"),
  working: agents.filter((a) => a.state === "working" || a.state === "waiting" || a.state === "error"),
  done: agents.filter((a) => a.state === "idle" && a.verb !== "Idle"),
  idle: agents.filter((a) => a.state === "idle" && a.verb === "Idle"),
  w,
});
const Pips = ({ a }: { a: Agent }) =>
  a.pips ? (
    <span className="lpips" style={{ ["--h" as string]: HUES[a.hue] }}>
      {Array.from({ length: a.pips.total }, (_, i) => (
        <i key={i} className={i < a.pips!.done ? "on" : ""} />
      ))}
    </span>
  ) : null;

function Row({ a, w, spot }: { a: Agent; w: World; spot: boolean }) {
  const [open, setOpen] = useState(false);
  const ask = a.ask ? w.asks.find((x) => x.id === a.ask && !x.res) : undefined;
  const x = open || spot;
  return (
    <div
      className={`lrow st-${a.state}${spot ? " spot on" : ""}`}
      data-testid="agent-row"
      data-agent={a.id}
      data-state={a.state}
      style={{ ["--h" as string]: HUES[a.hue] }}
    >
      <button className="lmain" onClick={() => setOpen(!open)} aria-expanded={x}>
        <span className="av">{a.name[0].toUpperCase()}</span>
        <span className="an">{a.name}</span>
        <span className="lverb">
          {a.state === "working" ? <VerbPill verbs={a.verb} detail={a.detail} hue={a.hue} /> : <span className={`vtxt`}>{a.verb}</span>}
        </span>
        <span className="grow" />
        <Pips a={a} />
        <span className="lsub">{a.sub}</span>
        <span className={`perm ${a.perm}`}>{a.perm}</span>
      </button>
      {ask && (
        <div className="lask">
          <AskCard a={ask} inline />
        </div>
      )}
      {x && (
        <div className="lx">
          {a.subs.length > 0 && <span>Sub-agents: {a.subs.map((s) => `${s.name} (${s.verb})`).join(", ")}</span>}
          <span>Tools used: {a.used.join(", ") || "none"}</span>
          <span>
            started {a.started} · {a.calls} tool calls · {a.model} · synthetic
          </span>
        </div>
      )}
    </div>
  );
}
export function Section({ w, spot }: { w: World; spot: boolean }) {
  return (
    <>
      <div className={`relcard flat${w.spot === "release" ? " spot on" : ""}`} data-spot="release" data-testid="release-card">
        <h3>{w.release.title}</h3>
        <Deck steps={w.release.steps} compact />
        <div className="relact">
          <button
            className={`btn sm${w.release.restart === "ready" ? " primary" : ""}`}
            disabled={w.release.restart !== "ready"}
            data-testid="restart-btn"
            onClick={() => {
              store.mutate((x) => {
                x.release.restart = "pending";
              });
              bus.toast("Restart queued (simulated)");
            }}
          >
            {w.release.restart === "ready" ? "Restart Mast to pick it up" : "Restart queued"}
          </button>
        </div>
      </div>
      <div className="metrics tight">
        {["disk", "tests", "soak", "tokens"].map((k) => w.metrics[k] && <MetricCard key={k} m={w.metrics[k]} spot={w.spot === k} />)}
      </div>
      {void spot}
    </>
  );
}

/* ---------- (b) calm list ---------- */
export function NowList({ w }: { w: World }) {
  const sh = useShell();
  const agents = sh.lab.nowScope === "global" ? w.agents : w.agents.filter((a) => a.win === sh.win);
  const g = group(w, agents);
  const [idle, setIdle] = useState(false);
  const sec = (title: string, list: Agent[], tone: string, spotKey?: string) =>
    list.length > 0 && (
      <section
        className={`lgroup g-${tone}${spotKey && w.spot === spotKey ? " spot on" : ""}`}
        data-testid={`group-${title.split(" ")[0].toLowerCase()}`}
      >
        <h3>
          {title}
          <span className="cnt">{list.length}</span>
        </h3>
        {list.map((a) => (
          <Row key={a.id} a={a} w={w} spot={w.spot === `zoom:${a.id}`} />
        ))}
      </section>
    );
  const orphan = openAsks(w).filter((a) => !agents.some((x) => x.ask === a.id));
  return (
    <div className="nowlist" data-testid="now-tab" data-variant="list">
      <div className="nowtop">
        <StatusLine w={w} spot={w.spot === "status"} />
      </div>
      {sec("Needs you", g.needs, "needs", "asks")}
      {orphan.length > 0 && (
        <section className="lgroup g-needs">
          {orphan.map((a) => (
            <AskCard key={a.id} a={a} inline />
          ))}
        </section>
      )}
      {sec("Working", g.working, "work", "agents")}
      {sec("Recently done", g.done, "done")}
      {g.idle.length > 0 && (
        <section className="lgroup g-idle">
          <button className="idlebtn" onClick={() => setIdle(!idle)} aria-expanded={idle}>
            <Icon n="chevron" className={`chev${idle ? " open" : ""}`} />
            Idle · {g.idle.length}
          </button>
          {idle && g.idle.map((a) => <Row key={a.id} a={a} w={w} spot={false} />)}
        </section>
      )}
      <h3 className="lh">System</h3>
      <Section w={w} spot={false} />
    </div>
  );
}

/* ---------- (c) timeline ---------- */
const EV_ICON: Record<string, string> = { release: "cube", worker: "check", gate: "flag", disk: "chart", decision: "check", run: "branch" };
export function NowTimeline({ w }: { w: World }) {
  const live = w.agents.filter((a) => a.state === "working");
  const asks = openAsks(w);
  return (
    <div className="nowtl" data-testid="now-tab" data-variant="timeline">
      <div className="nowtop">
        <StatusLine w={w} spot={w.spot === "status"} />
      </div>
      <div className="tlcols">
        <div>
          <section className={`tlpin${w.spot === "agents" || w.spot === "asks" ? " spot on" : ""}`} data-testid="timeline-live">
            <h3>Live now</h3>
            {asks.map((a) => (
              <div key={a.id} className="tlitem live gate" data-spot={a.id}>
                <span className="tlic">
                  <Icon n="flag" />
                </span>
                <div>
                  <AskCard a={a} inline />
                </div>
              </div>
            ))}
            {live.map((a) => (
              <div key={a.id} className="tlitem live" data-agent={a.id} style={{ ["--h" as string]: HUES[a.hue] }}>
                <span className="tlic run">
                  <Icon n="play" />
                </span>
                <div className="tlbody">
                  <b>{a.name}</b>
                  <VerbPill verbs={a.verb} detail={a.detail} hue={a.hue} />
                  <Pips a={a} />
                </div>
              </div>
            ))}
            {asks.length + live.length === 0 && <p className="muted">Nothing live.</p>}
          </section>
          <section className="tlstream" data-testid="timeline-stream">
            <h3>Today</h3>
            {w.events.map((e) => (
              <div key={e.id} className={`tlitem ${e.kind}`} data-testid="timeline-item">
                <span className="tlt">{e.t}</span>
                <span className="tlic">
                  <Icon n={EV_ICON[e.kind]} />
                </span>
                <span className="tltx">{e.text}</span>
              </div>
            ))}
          </section>
        </div>
        <aside className="tlside">
          <Section w={w} spot={false} />
        </aside>
      </div>
    </div>
  );
}
