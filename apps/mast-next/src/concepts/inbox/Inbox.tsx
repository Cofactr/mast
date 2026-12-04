import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Dots, VerbPill } from "../../dots";
import { Icon } from "../../ui";
import { MetricCard, Deck } from "../../cards2";
import { summary, type Ask } from "../../world";
import { ConceptHeader, ScenarioBar, TabStrip, useTheme, type ConceptProps, type TabDef } from "../common/scenario";
import { BEFORE_AFTER, DIFF_R1, DIFF_R2, EXCERPT_IMPL, HISTORY, PLAN_STEPS, RULES, type DFile } from "../common/data";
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
          {w.metrics["run-tests"] && (
            <div className="ix-mini">
              <MetricCard m={w.metrics["run-tests"]} />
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
            <MetricCard m={w.metrics.tests} />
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
            <MetricCard m={w.metrics.disk} />
          </div>
          <p className="ix-plain">Stopped by the disk guard at 50 GB free. 91 of 120 recordings were kept. Nothing was deleted.</p>
        </>
      )}
      {it.kind === "release" && (
        <>
          <Deck title={w.release.title} steps={w.release.steps} />
          <BA />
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

export function Card({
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
      data-id={it.id}
      data-kind={it.kind}
      aria-selected={sel}
      onClick={onSel}
    >
      <div className="ix-row">
        <span className="ix-k">
          <Icon n={K.icon} />
        </span>
        <div className="ix-main">
          <div className="ix-t">
            <span className="ix-kl">{K.label}</span>
            <h3>{it.title}</h3>
          </div>
          <div className="ix-s">
            {it.res ? (
              <b data-testid="item-res">{it.res.rule ? `auto-approved by rule ${it.res.rule}` : `${it.res.label} · by ${it.res.by}`}</b>
            ) : (
              it.sub
            )}
          </div>
          {it.note && !it.res && <div className="ix-rn">{it.note}</div>}
          {extra}
        </div>
        <span className="ix-meta">
          {it.owner} · {it.age}
        </span>
        {!it.res && (
          <div className="ix-acts">
            {it.acts.map((a) => {
              const arm = armed === `${it.id}:${a.key}`;
              return (
                <button
                  key={a.key}
                  data-testid={`act-${it.id}-${a.key}`}
                  title={`Shortcut: ${a.hot}`}
                  className={`ix-b${a.primary ? " p" : ""}${a.danger ? " d" : ""}${arm ? " armed" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAct(a.key);
                  }}
                >
                  {arm ? "Press again to confirm" : a.label}
                  <kbd className="cc-kbd">{a.hot}</kbd>
                </button>
              );
            })}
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
      {open && !it.res && <Context it={it} w={w} />}
    </article>
  );
}

function Strip({ w, spot }: { w: ReturnType<typeof useItems>["w"]; spot: string | null }) {
  const [open, setOpen] = useState(false);
  const s = summary(w);
  const working = w.agents.filter((a) => a.state === "working");
  return (
    <section className={`ix-strip${open ? " open" : ""}`} data-testid="strip" data-spot={spot ?? ""}>
      <button className="ix-sb" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="strip-toggle">
        <Dots pattern="equalizer" cols={5} rows={5} h={13} hue="fir" live={working.length > 0} />
        <span data-testid="strip-text">
          <b>{working.length} agents working</b> · last release 123 · disk {s.disk} GB free
        </span>
        <span className="grow" />
        <kbd className="cc-kbd">g</kbd>
        <Icon n="chevron" className={open ? "open" : ""} />
      </button>
      {open && (
        <div className="ix-sx" data-testid="strip-body">
          <div className="ix-ag">
            {w.agents.map((a) => (
              <div key={a.id} className={`ix-a ${a.state}`}>
                <span className="ix-an">{a.name}</span>
                {a.state === "working" ? <VerbPill verbs={a.verb} hue={a.hue} still /> : <span className="ix-av">{a.verb}</span>}
                {a.pips && (
                  <span className="ix-ap">
                    {a.pips.done}/{a.pips.total}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="ix-ms">
            <MetricCard m={w.metrics.disk} />
            <MetricCard m={w.metrics.tests} />
            <MetricCard m={w.metrics.soak} />
          </div>
        </div>
      )}
    </section>
  );
}

function Thread({ ask, owner }: { ask?: Ask; owner: string }) {
  const [msgs, setMsgs] = useState([{ who: "agent", text: ask ? ask.detail : "Working on it." }]);
  const [v, setV] = useState("");
  const send = () => {
    if (!v.trim()) return;
    setMsgs((m) => [...m, { who: "you", text: v }, { who: "agent", text: "Got it. I will carry on with that." }]);
    setV("");
  };
  return (
    <div className="ix-thread" data-testid="thread">
      <div className="ix-th">Thread · {owner}</div>
      {msgs.map((m, i) => (
        <p key={i} className={m.who}>
          <b>{m.who === "you" ? "You" : owner}</b>
          {m.text}
        </p>
      ))}
      <textarea
        data-testid="thread-input"
        value={v}
        placeholder="Reply (Enter sends)"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
    </div>
  );
}

export function InboxApp(props: ConceptProps) {
  useTheme("light");
  const { open, done, chapter, w } = useItems();
  const [view, setView] = useState<"inbox" | "done" | "rules">("inbox");
  const [sel, setSel] = useState(0);
  const [exp, setExp] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [tabs, setTabs] = useState<TabDef[]>([{ id: "home", title: "Inbox" }]);
  const [tab, setTab] = useState("home");
  const [threads, setThreads] = useState<Record<string, Item>>({});
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = open.filter((i) => !i.res);
  const cur = open[Math.min(sel, open.length - 1)];
  useEffect(() => {
    root.current?.focus();
  }, [tab]);
  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, open.length - 1)));
  }, [open.length]);
  const openThread = (it: Item) => {
    const id = `thread:${it.owner}`;
    setThreads((t) => ({ ...t, [id]: it }));
    setTabs((t) => (t.some((x) => x.id === id) ? t : [...t, { id, title: it.owner, closable: true, icon: "send" }]));
    setTab(id);
  };
  const close = (id: string) => {
    setTabs((t) => t.filter((x) => x.id !== id));
    if (tab === id) setTab("home");
  };
  const act = (it: Item, key: string) => {
    const a = it.acts.find((x) => x.key === key);
    if (!a) return;
    const id = `${it.id}:${key}`;
    if (a.danger && armed !== id) {
      setArmed(id);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setArmed(null), 3000);
      return;
    }
    setArmed(null);
    a.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (tab !== "home") {
      if (e.key === "Escape") close(tab);
      return;
    }
    if (e.key === "g") {
      (root.current?.querySelector("[data-testid=strip-toggle]") as HTMLElement | null)?.click();
      return;
    }
    if (view !== "inbox") {
      if (e.key === "Escape") setView("inbox");
      return;
    }
    if (e.key === "j" || e.key === "ArrowDown") {
      setSel((s) => Math.min(open.length - 1, s + 1));
      setArmed(null);
      e.preventDefault();
    } else if (e.key === "k" || e.key === "ArrowUp") {
      setSel((s) => Math.max(0, s - 1));
      setArmed(null);
      e.preventDefault();
    } else if (!cur) return;
    else if (e.key === "e") setExp(exp === cur.id ? null : cur.id);
    else if (e.key === "o" || e.key === "Enter") openThread(cur);
    else if (e.key === "Escape") {
      setExp(null);
      setArmed(null);
    } else if (!cur.res) {
      const a = cur.acts.find((x) => x.hot === e.key);
      if (a) act(cur, a.key);
    }
  };
  const asks = live.length;
  const tabDefs = tabs.map((t) => (t.id === "home" ? { ...t, badge: asks || undefined } : t));
  return (
    <div
      className="cc-root ix-root"
      ref={root}
      tabIndex={-1}
      onKeyDown={onKey}
      data-testid="inbox-app"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("textarea,input,button")) root.current?.focus();
      }}
    >
      <ConceptHeader
        name="B · Decision Inbox"
        pitch="Only what needs you, one click each. Everything else stays behind one quiet line."
        right={
          <span className="ix-count" data-testid="needs-count">
            {asks} need{asks === 1 ? "s" : ""} you
          </span>
        }
      />
      <ScenarioBar {...props} />
      <TabStrip tabs={tabDefs} active={tab} onPick={setTab} onClose={close} />
      <main className="ix-main-pane">
        {tab === "home" ? (
          <div className="ix-col">
            <nav className="ix-views" data-testid="views">
              {(
                [
                  ["inbox", "Inbox", asks],
                  ["done", "Done", done.length + HISTORY.length],
                  ["rules", "Rules", RULES.length],
                ] as const
              ).map(([k, l, n]) => (
                <button key={k} data-testid={`view-${k}`} className={view === k ? "on" : ""} onClick={() => setView(k)}>
                  {l}
                  <em>{n}</em>
                </button>
              ))}
              <span className="grow" />
              <span className="ix-hint">
                <kbd className="cc-kbd">j</kbd>
                <kbd className="cc-kbd">k</kbd> move <kbd className="cc-kbd">a</kbd> approve <kbd className="cc-kbd">r</kbd> reject{" "}
                <kbd className="cc-kbd">e</kbd> expand <kbd className="cc-kbd">o</kbd> thread
              </span>
            </nav>
            {view === "inbox" && (
              <div className="ix-list" data-testid="inbox-list">
                {open.map((it, i) => (
                  <Card
                    key={it.id}
                    it={it}
                    sel={i === sel}
                    open={exp === it.id}
                    armed={armed}
                    w={w}
                    onSel={() => setSel(i)}
                    onAct={(k) => act(it, k)}
                    onToggle={() => setExp(exp === it.id ? null : it.id)}
                    onThread={() => openThread(it)}
                  />
                ))}
                {asks === 0 && (
                  <div className="ix-zero" data-testid="inbox-zero">
                    <Dots pattern="check" cols={9} rows={9} h={40} hue="clover" live={false} />
                    <h2>Inbox zero</h2>
                    <p>
                      Nothing needs you. {done.filter((d) => d.res?.by === "you").length} decisions made,{" "}
                      {done.filter((d) => d.res?.rule).length} by rule.
                    </p>
                  </div>
                )}
              </div>
            )}
            {view === "done" && (
              <ul className="ix-done" data-testid="done-list">
                {[
                  ...done.map((d) => ({
                    id: d.id,
                    title: d.title,
                    who: d.res!.rule ? `auto-approved by rule ${d.res!.rule}` : `${d.res!.label} · you`,
                    when: "now",
                  })),
                  ...HISTORY.map((h) => ({
                    id: h.id,
                    title: h.title,
                    who: h.by.startsWith("rule:") ? `auto-approved by rule ${h.by.slice(5)}` : `${h.label} · you`,
                    when: h.when,
                  })),
                ].map((d) => (
                  <li key={d.id}>
                    <Icon n="check" />
                    <span>{d.title}</span>
                    <em>{d.who}</em>
                    <time>{d.when}</time>
                  </li>
                ))}
              </ul>
            )}
            {view === "rules" && (
              <ul className="ix-rules" data-testid="rules-list">
                {RULES.map((r) => (
                  <li key={r.id}>
                    <code>{r.id}</code>
                    <span>{r.text}</span>
                    <em>
                      {r.ask ? "always asks" : `used ${r.used}×`} · last {r.last}
                    </em>
                  </li>
                ))}
              </ul>
            )}
            <Strip w={w} spot={w.spot} />
          </div>
        ) : (
          <Thread ask={threads[tab]?.ask} owner={threads[tab]?.owner ?? "agent"} />
        )}
      </main>
    </div>
  );
}
export default InboxApp;
