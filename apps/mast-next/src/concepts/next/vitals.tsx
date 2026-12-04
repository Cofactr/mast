import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Deck, MetricCard } from "../../cards2";
import { Dots } from "../../dots";
import { Icon } from "../../ui";
import { Card } from "../chat/cards";
import { summary, useWorld, type Metric, type World } from "../../world";

/** One-line system vitals. Each item opens the relevant card in a popover. */
const useTick = () => {
  const [s, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return s;
};
/** Mocked usage per provider account: share of the 5-hour and weekly limits, tokens today. */
interface Acct {
  provider: "Claude" | "Codex";
  label: string;
  five: number;
  week: number;
  today: string;
  resets: string;
  dash?: boolean;
  series: { Today: number[]; "7 days": number[] };
}
const ACCOUNTS: Acct[] = [
  {
    provider: "Claude",
    label: "Work",
    five: 72,
    week: 41,
    today: "0.9 M",
    resets: "1 h 20 m",
    series: { Today: [0, 0.05, 0.15, 0.3, 0.42, 0.5, 0.61, 0.74, 0.83, 0.9], "7 days": [1.1, 1.6, 0.9, 1.9, 2.2, 0.4, 0.9] },
  },
  {
    provider: "Claude",
    label: "Personal",
    five: 18,
    week: 55,
    today: "0.3 M",
    resets: "3 h 05 m",
    dash: true,
    series: { Today: [0, 0, 0.02, 0.08, 0.1, 0.12, 0.2, 0.24, 0.27, 0.3], "7 days": [0.6, 0.2, 1.4, 0.8, 0.5, 1.2, 0.3] },
  },
  {
    provider: "Codex",
    label: "Personal",
    five: 34,
    week: 22,
    today: "0.6 M",
    resets: "2 h 40 m",
    series: { Today: [0, 0.1, 0.12, 0.18, 0.3, 0.38, 0.41, 0.5, 0.56, 0.6], "7 days": [0.4, 0.9, 1.3, 0.7, 1.1, 0.2, 0.6] },
  },
];
const PROVIDERS = ["Claude", "Codex"] as const;
const level = (pct: number) => (pct >= 90 ? "err" : pct >= 70 ? "warn" : "ok");
const Bar = ({ pct, title, id }: { pct: number; title: string; id?: string }) => (
  <span className={`vt-bar ${level(pct)}`} title={title} data-testid={id}>
    <span style={{ width: `${pct}%` }} />
  </span>
);
const X_LABELS = {
  Today: ["08", "09", "10", "11", "12", "13", "14", "15", "16", "now"],
  "7 days": ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "today"],
} as const;
type Range = keyof typeof X_LABELS;
/** One line per account on one axis: colour = provider, dashed = second account of the same provider. Hover shows every account at that point. */
function UsageChart() {
  const [range, setRange] = useState<Range>("Today");
  const [hi, setHi] = useState<number | null>(null);
  const W = 350,
    H = 120,
    L = 30,
    R = 92,
    T = 8,
    B = 18;
  const xs = X_LABELS[range];
  const n = xs.length;
  const max = Math.max(...ACCOUNTS.flatMap((a) => a.series[range]));
  const top = Math.ceil(max * 2) / 2 || 1;
  const x = (i: number) => L + (i * (W - L - R)) / (n - 1);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const ends = ACCOUNTS.map((a) => ({ a, y: y(a.series[range][n - 1]) })).sort((p, q) => p.y - q.y);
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
        <b>Tokens{range === "Today" ? " today, running total" : " per day"}</b>
        <span className="grow" />
        {(Object.keys(X_LABELS) as Range[]).map((k) => (
          <button
            key={k}
            className={`vu-rng${k === range ? " on" : ""}`}
            onClick={() => {
              setRange(k);
              setHi(null);
            }}
            data-testid={`usage-range-${k}`}
          >
            {k}
          </button>
        ))}
      </div>
      <div className="vu-legend">
        {ACCOUNTS.map((a) => (
          <span key={a.provider + a.label}>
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
          {xs.map(
            (t, i) =>
              (i % (n > 8 ? 3 : 1) === 0 || i === n - 1) && (
                <text key={t} x={x(i)} y={H - 4} className="vu-ax" textAnchor="middle">
                  {t}
                </text>
              ),
          )}
          {hi !== null && <line x1={x(hi)} x2={x(hi)} y1={T} y2={H - B} className="vu-cross" />}
          {ACCOUNTS.map((a) => (
            <path
              key={a.provider + a.label}
              d={a.series[range].map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join("")}
              className={`vu-line vu-s-${a.provider}`}
              strokeDasharray={a.dash ? "5 4" : undefined}
            />
          ))}
          {hi !== null &&
            ACCOUNTS.map((a) => (
              <circle key={a.provider + a.label} cx={x(hi)} cy={y(a.series[range][hi])} r={4} className={`vu-dot vu-f-${a.provider}`} />
            ))}
          {ends.map(({ a, y: ly }) => (
            <text key={a.provider + a.label} x={W - R + 6} y={ly + 3} className="vu-end">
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
            <b>{range === "Today" && xs[hi] !== "now" ? `${xs[hi]}:00` : xs[hi]}</b>
            {ACCOUNTS.map((a) => (
              <span key={a.provider + a.label}>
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
                {a.provider} {a.label} <b>{a.series[range][hi].toFixed(2)} M</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
function UsageCard() {
  return (
    <div className="vt-card vt-usage" data-testid="usage-card">
      <b>Usage by account</b>
      <UsageChart />
      {PROVIDERS.map((p) => (
        <div key={p} className="vu-prov">
          <div className="vu-head">{p}</div>
          {ACCOUNTS.filter((a) => a.provider === p).map((a) => (
            <div key={a.label} className="vu-row" data-testid={`usage-${p}-${a.label}`}>
              <span className="vu-name">{a.label}</span>
              <span className="vu-lim">
                5 h <Bar pct={a.five} title={`${a.five}% of the 5-hour limit`} /> {a.five}%
              </span>
              <span className="vu-lim">
                week <Bar pct={a.week} title={`${a.week}% of the weekly limit`} /> {a.week}%
              </span>
              <span className="mut">
                {a.today} today · resets in {a.resets}
              </span>
            </div>
          ))}
        </div>
      ))}
      <span className="mut">Synthetic numbers. Bars turn amber at 70 % and red at 90 %.</span>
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
const cpuMetric = (w: World, cpu: number): Metric => ({
  id: "cpu",
  title: "CPU: Mast and agents",
  icon: "chart",
  hue: "cobalt",
  value: String(cpu),
  unit: "%",
  delta: { text: `${w.agents.filter((a) => a.state === "working").length} agents working`, tone: "idle" },
  context: "Mast and the agent processes, on 8 cores",
  range: "20 min",
  band: [10, 45],
  bandLabel: "normal",
  series: { "20 min": [22, 24, 21, 27, 31, 29, 33, 30, cpu - 2, cpu] },
});

export function Vitals() {
  const w = useWorld();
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
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", d);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", d);
      document.removeEventListener("keydown", k);
    };
  }, [open]);
  const working = w.agents.filter((a) => a.state === "working").length;
  const waiting = w.agents.filter((a) => a.state === "waiting" || a.state === "needs").length;
  const idle = w.agents.filter((a) => a.state === "idle" && !a.old).length;
  const disk = w.metrics.disk;
  const dTone = Number(disk.value) < 100 ? "err" : "ok";
  const cpu = 18 + working * 7;
  const mem = (9.4 + working * 0.6).toFixed(1);
  const relDeck = w.runs["r-pipe"]?.panels.find((p) => p.k === "deck" && p.id === "p-rel");
  const relRunning = relDeck?.k === "deck" && w.runs["r-pipe"].state !== "done" ? relDeck : null;
  const building = w.release.restart === "building";
  const job = building
    ? {
        name: w.release.title,
        steps: w.release.steps,
        base: 2 * 60 + 10,
        note: w.release.steps.find((x) => x.state === "running")?.title ?? "Release",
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
        pop={<Card c={{ k: "workers" }} w={w} onWalk={() => {}} />}
      >
        <Dots pattern="equalizer" cols={5} rows={5} h={13} hue={working ? "clover" : "silicon"} live={working > 0} />
        <b data-testid="v-working">{working}</b> working · {waiting > 0 && <i className="nx-wdot" />}
        <b>{waiting}</b> waiting · <b>{idle}</b> idle
      </Item>
      <Item id="tokens" open={open === "tokens"} onToggle={() => toggle("tokens")} pop={<UsageCard />}>
        <Icon n="spark" />
        {PROVIDERS.map((p) => (
          <span key={p} className="vt-prov">
            {p}{" "}
            {ACCOUNTS.filter((a) => a.provider === p).map((a) => (
              <Bar
                key={a.label}
                id={`v-tok-${p}-${a.label}`}
                pct={a.five}
                title={`${p} · ${a.label}: ${a.five}% of the 5-hour limit, ${a.week}% of the week`}
              />
            ))}
          </span>
        ))}
      </Item>
      <Item
        id="disk"
        open={open === "disk"}
        onToggle={() => toggle("disk")}
        tone={dTone === "err" ? "err" : "idle"}
        pop={<MetricCard m={disk} />}
      >
        <Icon n="cube" />
        <b data-testid="v-disk">{disk.value} GB</b> free
      </Item>
      <Item id="cpu" open={open === "cpu"} onToggle={() => toggle("cpu")} pop={<MetricCard m={cpuMetric(w, cpu)} />}>
        <Icon n="chart" />
        cpu <b>{cpu}%</b> · mem <b>{mem} GB</b>
      </Item>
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
