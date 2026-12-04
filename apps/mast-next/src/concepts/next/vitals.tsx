import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Deck, MetricCard } from "../../cards2";
import { Dots } from "../../dots";
import { Icon } from "../../ui";
import { useEscapeLayer } from "../../escape";
import { useBridge } from "../../api/bridge";
import { useItems } from "../inbox/store";
import { agentState } from "../../api/fromContract";
import { tabs } from "./tabs";
import type { Account } from "../../api/contract";
import { type Metric } from "../../world";
import { summary, type Domain, useDomain } from "../../api/domain";

/** One-line system vitals. Each item opens the relevant card in a popover. */
const useTick = () => {
  const [s, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return s;
};
/** One account as the bridge reports it: a harness, a usage share when known and a history of token use when known. */
interface Acct {
  key: string;
  provider: string;
  label: string;
  pct: number | null;
  dash: boolean;
  series: number[];
  reason: string | null;
}
const PROVIDER_NAME: Record<string, string> = { claude: "Claude", codex: "Codex" };
const providerName = (h: string) => PROVIDER_NAME[h] ?? h;
function accountsOf(accounts: Account[]): Acct[] {
  const seen: Record<string, number> = {};
  return accounts.map((a) => {
    const n = (seen[a.harness] = (seen[a.harness] ?? 0) + 1);
    const prefix = `${providerName(a.harness)} `;
    return {
      key: a.id,
      provider: providerName(a.harness),
      label: a.name.startsWith(prefix) ? a.name.slice(prefix.length) : a.name,
      pct: a.usage === null && !a.usagePercent ? null : a.usagePercent,
      dash: n > 1,
      series: a.usageHistory ?? [],
      reason: a.usageUnavailableReason,
    };
  });
}
const level = (pct: number) => (pct >= 90 ? "err" : pct >= 70 ? "warn" : "ok");
const Bar = ({ pct, title, id }: { pct: number; title: string; id?: string }) => (
  <span className={`vt-bar ${level(pct)}`} title={title} data-testid={id}>
    <span style={{ width: `${pct}%` }} />
  </span>
);
/** One line per account on one axis: colour = provider, dashed = second account of the same provider. Hover shows every account at that point. */
function UsageChart({ accounts }: { accounts: Acct[] }) {
  const [hi, setHi] = useState<number | null>(null);
  const W = 350,
    H = 120,
    L = 30,
    R = 92,
    T = 8,
    B = 18;
  const lines = accounts.filter((a) => a.series.length > 1);
  const n = Math.max(2, ...lines.map((a) => a.series.length));
  const max = Math.max(...lines.flatMap((a) => a.series));
  const top = Math.ceil(max * 2) / 2 || 1;
  const x = (i: number) => L + (i * (W - L - R)) / (n - 1);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const ends = lines.map((a) => ({ a, y: y(a.series[a.series.length - 1]) })).sort((p, q) => p.y - q.y);
  ends.forEach((e, i) => {
    if (i && e.y - ends[i - 1].y < 11) e.y = ends[i - 1].y + 11;
  });
  const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHi(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))));
  };
  return (
    <div className="vu-chart" data-testid="usage-chart">
      <div className="vu-chart-head">
        <b>Tokens used today</b>
        <span className="mut"> · millions</span>
        <span className="mut"> · share of each account’s limit, over the last 5 hours</span>
      </div>
      <div className="vu-legend">
        {lines.map((a) => (
          <span key={a.key}>
            <svg width="18" height="6">
              <line x1="1" y1="3" x2="17" y2="3" className={`vu-s-${a.provider}`} strokeDasharray={a.dash ? "4 3" : undefined} />
            </svg>
            {a.provider} {a.label}
          </span>
        ))}
      </div>
      <div className="vu-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          onMouseMove={onMove}
          onMouseLeave={() => setHi(null)}
          role="img"
          aria-label="Token use per account"
        >
          {[0, top / 2, top].map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="vu-grid" />
              <text x={L - 5} y={y(v) + 3} className="vu-ax" textAnchor="end">
                {v} M
              </text>
            </g>
          ))}
          <text x={x(0)} y={H - 4} className="vu-ax" textAnchor="middle">
            earlier
          </text>
          <text x={x(n - 1)} y={H - 4} className="vu-ax" textAnchor="middle">
            now
          </text>
          {hi !== null && <line x1={x(hi)} x2={x(hi)} y1={T} y2={H - B} className="vu-cross" />}
          {lines.map((a) => (
            <path
              key={a.key}
              d={a.series.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join("")}
              className={`vu-line vu-s-${a.provider}`}
              strokeDasharray={a.dash ? "5 4" : undefined}
            />
          ))}
          {hi !== null &&
            lines.map((a) => (
              <circle
                key={a.key}
                cx={x(hi)}
                cy={y(a.series[Math.min(hi, a.series.length - 1)])}
                r={4}
                className={`vu-dot vu-f-${a.provider}`}
              />
            ))}
          {ends.map(({ a, y: ly }) => (
            <text key={a.key} x={W - R + 6} y={ly + 3} className="vu-end">
              {a.provider} {a.label}
            </text>
          ))}
        </svg>
        {hi !== null && (
          <div
            className="vu-tip"
            data-testid="usage-tip"
            style={
              hi > (n - 1) / 2 ? { right: `calc(${100 - (x(hi) / W) * 100}% + 10px)` } : { left: `calc(${(x(hi) / W) * 100}% + 10px)` }
            }
          >
            <b>{hi === n - 1 ? "now" : `${n - 1 - hi} before`}</b>
            {lines.map((a) => (
              <span key={a.key}>
                <svg width="14" height="6" className="vu-sw">
                  <line
                    x1="1"
                    y1="3"
                    x2="13"
                    y2="3"
                    className={`vu-s-${a.provider}`}
                    strokeWidth={2}
                    strokeDasharray={a.dash ? "3 2" : undefined}
                  />
                </svg>
                {a.provider} {a.label} <b>{a.series[Math.min(hi, a.series.length - 1)].toFixed(2)} M</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
function UsageCard({ accounts }: { accounts: Acct[] }) {
  const providers = [...new Set(accounts.map((a) => a.provider))];
  return (
    <div className="vt-card vt-usage" data-testid="usage-card">
      <b>Usage by account</b>
      <span className="mut">Bars show the share of each account’s usage limit that is used.</span>
      {accounts.some((a) => a.series.length > 1) && <UsageChart accounts={accounts} />}
      {providers.map((p) => (
        <div key={p} className="vu-prov">
          <div className="vu-head">{p}</div>
          {accounts
            .filter((a) => a.provider === p)
            .map((a) => (
              <div key={a.key} className="vu-row" data-testid={`usage-${p}-${a.label}`}>
                <span className="vu-name">{a.label}</span>
                {a.pct === null ? (
                  <span className="mut">{a.reason ?? "No usage figure"}</span>
                ) : (
                  <span className="vu-lim">
                    <Bar pct={a.pct} title={`${a.pct}% of the limit`} /> {a.pct}%
                  </span>
                )}
              </div>
            ))}
        </div>
      ))}
      {accounts.length === 0 && <span className="mut">Mast reports no accounts.</span>}
    </div>
  );
}
const mmss = (sec: number) => `${Math.floor(sec / 60)} m ${String(sec % 60).padStart(2, "0")} s`;

function Item({
  id,
  open,
  onToggle,
  tone = "idle",
  children,
  pop,
}: {
  id: string;
  open: boolean;
  onToggle: () => void;
  tone?: string;
  children: ReactNode;
  pop?: ReactNode;
}) {
  return (
    <div className="vt-wrap">
      <button className={`vt vt-${tone}${open ? " on" : ""}`} data-testid={`vital-${id}`} aria-expanded={open} onClick={onToggle}>
        {children}
      </button>
      {open && pop && (
        <div className="vt-pop" data-testid={`vital-pop-${id}`} role="dialog" aria-label={id}>
          {pop}
        </div>
      )}
    </div>
  );
}
/** Disk card: the live figure, with the history the mock world has when it has one. */
const diskMetric = (w: Domain, gb: number): Metric => ({
  ...(w.standIn.metrics.disk ?? {
    id: "disk",
    title: "Disk free",
    icon: "cube",
    hue: "clover",
    unit: "GB",
    context: "",
    range: "Today",
    series: { Today: [gb] },
  }),
  value: String(gb),
});
const cpuMetric = (w: Domain, cpu: number): Metric => ({
  id: "cpu",
  title: "CPU: Mast and agents",
  icon: "chart",
  hue: "cobalt",
  value: String(cpu),
  unit: "%",
  delta: { text: `${w.standIn.chats.filter((a) => a.state === "working").length} agents working`, tone: "idle" },
  context: "Mast and the agent processes, on 8 cores",
  range: "20 min",
  band: [10, 45],
  bandLabel: "normal",
  series: { "20 min": [22, 24, 21, 27, 31, 29, 33, 30, cpu - 2, cpu] },
});

/** One row per agent that is waiting or working: dot, name, one line of state, project. Click opens its chat. Idle agents are a count. */
function WorkersPopover({ onInbox, onClose }: { onInbox: () => void; onClose: () => void }) {
  const { snapshot } = useBridge();
  const chats = snapshot.chats.map((c) => {
    const asking = snapshot.decisions.some((d) => d.chatId === c.id);
    return { c, asking, working: !asking && agentState(c.status) === "working" };
  });
  const working = chats
    .filter((r) => r.working)
    .map(({ c }) => {
      const item = snapshot.items.find((i) => i.chatIds.includes(c.id));
      return { c, project: snapshot.projects.find((p) => p.id === item?.projectId)?.name ?? "", line: item?.title ?? "" };
    })
    .sort((a, b) => (b.c.lastActivityAt ?? 0) - (a.c.lastActivityAt ?? 0));
  const waiting = snapshot.decisions.length;
  const shown = working.slice(0, 20);
  return (
    <div className="vt-card mn-workers" data-testid="workers-popover">
      {working.length === 0 && <span className="mut">No agents are working.</span>}
      {shown.map(({ c, project, line }) => (
        <button
          key={c.id}
          className="mn-wrow"
          data-testid={`worker-${c.id}`}
          data-state="working"
          onClick={() => (onClose(), tabs.open(`chat:${c.id}`))}
        >
          <i className="mn-wd working" />
          <b>{c.title}</b>
          <span className="mut mn-wline">{line}</span>
          <span className="mut mn-wproj">{project}</span>
        </button>
      ))}
      {working.length > shown.length && (
        <button className="mn-link mn-wmore" data-testid="workers-show-all" onClick={() => (onClose(), tabs.open("map"))}>
          Show all in Map ({working.length - shown.length} more)
        </button>
      )}
      {waiting > 0 && (
        <button className="mn-link mn-wmore" data-testid="workers-waiting" onClick={onInbox}>
          {waiting} {waiting === 1 ? "decision" : "decisions"} waiting
        </button>
      )}
    </div>
  );
}

export function Vitals() {
  const w = useDomain();
  const { vitals, snapshot } = useBridge();
  const accounts = accountsOf(vitals.accounts);
  const s = summary(w);
  const tick = useTick();
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const toggle = (id: string) => setOpen((o) => (o === id ? null : id));
  useEffect(() => {
    if (!open) return;
    const d = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("mousedown", d);
    return () => document.removeEventListener("mousedown", d);
  }, [open]);
  useEscapeLayer(() => setOpen(null), open !== null);
  // one definition of working everywhere: a running chat with no open decision
  const working = snapshot.chats.filter(
    (c) => agentState(c.status) === "working" && !snapshot.decisions.some((d) => d.chatId === c.id),
  ).length;
  const decisions = useItems({ noStale: true }).open.filter((i) => !i.res).length;
  const diskGb = vitals.diskFreeBytes === null ? null : Math.round(vitals.diskFreeBytes / 1e9);
  const dTone = diskGb !== null && diskGb < 50 ? "err" : "ok";
  const cpu = vitals.cpuPercent === null ? null : Math.round(vitals.cpuPercent);
  const mem = vitals.memoryUsedBytes === null ? null : (vitals.memoryUsedBytes / 1e9).toFixed(1);
  const relDeck = w.standIn.runs["r-pipe"]?.panels.find((p) => p.k === "deck" && p.id === "p-rel");
  const relRunning = relDeck?.k === "deck" && w.standIn.runs["r-pipe"].state !== "done" ? relDeck : null;
  const building = w.standIn.release.restart === "building";
  const job = building
    ? {
        name: w.standIn.release.title,
        steps: w.standIn.release.steps,
        base: 2 * 60 + 10,
        note: w.standIn.release.steps.find((x) => x.state === "running")?.title ?? "Release",
      }
    : relRunning
      ? {
          name: relRunning.title,
          steps: relRunning.steps,
          base: 2 * 60 + 10,
          note: relRunning.steps.find((x) => x.state === "running")?.title ?? "Release",
        }
      : null;
  return (
    <div className="vitals" data-testid="vitals" ref={root} role="status" aria-label="System vitals">
      <Item
        id="agents"
        open={open === "agents"}
        onToggle={() => toggle("agents")}
        tone={s.lamp === "error" ? "err" : "idle"}
        pop={<WorkersPopover onClose={() => setOpen(null)} onInbox={() => (setOpen(null), tabs.open("inbox"))} />}
      >
        <Dots pattern="equalizer" cols={5} rows={5} h={13} hue={working ? "clover" : "silicon"} live={working > 0} />
        <b data-testid="v-working">{working}</b> {working === 1 ? "agent" : "agents"} working · {decisions > 0 && <i className="mn-wdot" />}
        <b data-testid="v-waiting">{decisions}</b> decisions
      </Item>
      <Item id="tokens" open={open === "tokens"} onToggle={() => toggle("tokens")} pop={<UsageCard accounts={accounts} />}>
        <Icon n="spark" />
        Usage
        {accounts
          .filter((a) => a.pct !== null)
          .map((a) => (
            <span key={a.key} className="mn-uses">
              <Bar id={`v-tok-${a.provider}-${a.label}`} pct={a.pct!} title={`${a.provider} · ${a.label}: ${a.pct}% of the limit`} />{" "}
              {a.pct}%
            </span>
          ))}
      </Item>
      {diskGb !== null && (
        <Item
          id="disk"
          open={open === "disk"}
          onToggle={() => toggle("disk")}
          tone={dTone === "err" ? "err" : "idle"}
          pop={<MetricCard m={diskMetric(w, diskGb)} />}
        >
          <Icon n="cube" />
          <b data-testid="v-disk">{diskGb} GB</b>
        </Item>
      )}
      {cpu !== null && (
        <Item id="cpu" open={open === "cpu"} onToggle={() => toggle("cpu")} pop={<MetricCard m={cpuMetric(w, cpu)} />}>
          <Icon n="chart" />
          cpu <b>{cpu}%</b>
          {mem !== null && (
            <>
              {" "}
              · mem <b>{mem} GB</b>
            </>
          )}
        </Item>
      )}
      {job && (
        <Item id="job" open={open === "job"} onToggle={() => toggle("job")} tone="run" pop={<Deck title={job.name} steps={job.steps} />}>
          <Dots pattern="wave" cols={6} rows={5} h={13} hue="cobalt" />
          <b data-testid="v-job">{job.name}</b>{" "}
          <i className="d" title={`running ${mmss(job.base + tick)}`}>
            {job.note}
          </i>
        </Item>
      )}
    </div>
  );
}
