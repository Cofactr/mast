import { useMemo, useState, type CSSProperties } from "react";
import { Dots, HUES, VerbPill, type Hue } from "./dots";
import { Icon } from "./ui";
import { useDesign } from "./design";
import type { DeckStep, Metric } from "./world";

const hv = (h: Hue): CSSProperties => ({ ["--h" as string]: HUES[h] });

/* ---------- metric card: big number, unit, delta chip, one context line, sparkline with a target band ---------- */
export function Sparkline({
  data,
  band,
  bandLabel,
  guard,
  hue,
  w = 168,
  h = 64,
}: {
  data: number[];
  band?: [number, number];
  bandLabel?: string;
  guard?: number;
  hue: Hue;
  w?: number;
  h?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const g = useMemo(() => {
    const vals = [...data, ...(band ?? []), ...(guard !== undefined ? [guard] : [])];
    let lo = Math.min(...vals),
      hi = Math.max(...vals);
    if (hi === lo) {
      hi += 1;
      lo -= 1;
    }
    const pad = (hi - lo) * 0.12;
    lo -= pad;
    hi += pad;
    const px = 6,
      py = 8;
    const x = (i: number) => px + (i / Math.max(1, data.length - 1)) * (w - px * 2 - 14);
    const y = (v: number) => h - py - ((v - lo) / (hi - lo)) * (h - py * 2);
    const pts = data.map((v, i) => [x(i), y(v)] as const);
    const d = pts
      .map(([a, b], i) => {
        if (i === 0) return `M${a},${b}`;
        const [pa, pb] = pts[i - 1];
        const cx = (pa + a) / 2;
        return `C${cx},${pb} ${cx},${b} ${a},${b}`;
      })
      .join(" ");
    return { x, y, pts, d, area: `${d} L${pts[pts.length - 1][0]},${h} L${pts[0][0]},${h} Z` };
  }, [data, band, guard, w, h]);
  const gid = useMemo(() => `sg${Math.random().toString(36).slice(2, 8)}`, []);
  const last = g.pts[g.pts.length - 1];
  const hp = hover !== null ? g.pts[hover] : last;
  return (
    <svg
      className="spark"
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      style={hv(hue)}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const rel = ((e.clientX - r.left) / r.width) * w;
        let b = 0,
          bd = 1e9;
        g.pts.forEach(([px], i) => {
          const dd = Math.abs(px - rel);
          if (dd < bd) {
            bd = dd;
            b = i;
          }
        });
        setHover(b);
      }}
      role="img"
      aria-label="trend"
    >
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--h)" stopOpacity=".34" />
          <stop offset="1" stopColor="var(--h)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {band && (
        <g>
          <rect className="band" x="0" width={w} y={g.y(band[1])} height={Math.max(2, g.y(band[0]) - g.y(band[1]))} />
          {bandLabel && (
            <text className="bl" x="4" y={g.y(band[1]) + 9}>
              {bandLabel}
            </text>
          )}
        </g>
      )}
      {guard !== undefined && (
        <g>
          <line className="guard" x1="0" x2={w} y1={g.y(guard)} y2={g.y(guard)} />
          <text className="gl" x={w - 4} y={g.y(guard) - 3} textAnchor="end">
            guard {guard}
          </text>
        </g>
      )}
      <path d={g.area} fill={`url(#${gid})`} />
      <path className="ln" d={g.d} />
      {hover !== null && <line className="cross" x1={hp[0]} x2={hp[0]} y1="0" y2={h} />}
      <circle className="ring" cx={hp[0]} cy={hp[1]} r="6" />
      <circle className="dot" cx={hp[0]} cy={hp[1]} r="2.8" />
      {hover !== null && (
        <text className="tip" x={Math.min(w - 20, Math.max(16, hp[0]))} y={Math.max(10, hp[1] - 10)} textAnchor="middle">
          {data[hover]}
        </text>
      )}
    </svg>
  );
}
export function MetricCard(p: { m: Metric; spot?: boolean }) {
  return useDesign().cards === "rows" ? <MetricRow {...p} /> : <MetricBig {...p} />;
}
/** Compact variant: one line per fact, inline chips and sparkline; click to expand. */
function MetricRow({ m, spot }: { m: Metric; spot?: boolean }) {
  const [open, setOpen] = useState(false);
  const data = m.series[m.range] ?? Object.values(m.series)[0] ?? [];
  return (
    <article
      className={`mrow h-${m.hue}${open ? " open" : ""}${spot ? " spot on" : ""}`}
      style={hv(m.hue)}
      data-testid={`metric-${m.id}`}
      data-spot={m.id}
    >
      <button className="mrl" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="mic">
          <Icon n={m.icon} />
        </span>
        <span className="mt">{m.title}</span>
        <span className="grow" />
        <b data-testid="metric-value">
          {m.value}
          <small>{m.unit}</small>
        </b>
        {m.delta && <span className={`dchip ${m.delta.tone}`}>{m.delta.text}</span>}
        <Sparkline data={data} hue={m.hue} w={72} h={22} />
        <Icon n="chevron" className={`chev${open ? " open" : ""}`} />
      </button>
      {open && (
        <div className="mrx">
          <div className="mctx">{m.context}</div>
          <Sparkline data={data} band={m.band} bandLabel={m.bandLabel} guard={m.guard} hue={m.hue} w={260} h={64} />
        </div>
      )}
    </article>
  );
}
function MetricBig({ m, spot }: { m: Metric; spot?: boolean }) {
  const ranges = Object.keys(m.series);
  const [ri, setRi] = useState(Math.max(0, ranges.indexOf(m.range)));
  const range = ranges[ri] ?? m.range;
  const data = m.series[range] ?? [];
  return (
    <article className={`metric h-${m.hue}${spot ? " spot on" : ""}`} style={hv(m.hue)} data-testid={`metric-${m.id}`} data-spot={m.id}>
      <header>
        <span className="mic">
          <Icon n={m.icon} />
        </span>
        <h4>{m.title}</h4>
        <span className="grow" />
        <span className="mrange">{range}</span>
        <button
          className="mchev"
          aria-label={`Change range for ${m.title}`}
          title="Change range"
          onClick={() => setRi((ri + 1) % ranges.length)}
        >
          <Icon n="chevron" />
        </button>
      </header>
      <div className="mbody">
        <div className="mleft">
          <div className="mnum">
            <b data-testid="metric-value">{m.value}</b>
            <span className="unit">{m.unit}</span>
            {m.delta && (
              <span className={`dchip ${m.delta.tone}`}>
                <Icon n={m.delta.tone === "err" ? "down" : "chevron"} className={m.delta.tone === "err" ? "" : "up"} />
                {m.delta.text}
              </span>
            )}
          </div>
          <div className="mctx">{m.context}</div>
        </div>
        <Sparkline data={data} band={m.band} bandLabel={m.bandLabel} guard={m.guard} hue={m.hue} />
      </div>
    </article>
  );
}

/* ---------- deck: finished steps collapse to a line with a duration; the current step shows live dot-matrix and its log line ---------- */
const stamp = (i: number) =>
  `14:${String(2 + i).padStart(2, "0")}:${String((i * 17 + 12) % 60).padStart(2, "0")}.${String(100 + ((i * 331) % 900))}`;
export function Deck(p: {
  title?: string;
  steps: DeckStep[];
  plain?: string;
  onOption?: (k: string) => void;
  options?: string;
  compact?: boolean;
}) {
  return useDesign().cards === "rows" ? <DeckRows {...p} /> : <DeckBig {...p} />;
}
function DeckRows({
  title,
  steps,
  plain,
  onOption,
  options,
}: {
  title?: string;
  steps: DeckStep[];
  plain?: string;
  onOption?: (k: string) => void;
  options?: string;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const done = steps.filter((s) => s.state === "done").length;
  return (
    <section className="drows" data-testid="deck" aria-label={title ?? "Steps"}>
      {title && (
        <header className="dkh">
          <h4>{title}</h4>
          <span className="dkn">
            {done}/{steps.length}
          </span>
        </header>
      )}
      {steps.map((s) => {
        const hue: Hue = s.state === "stopped" || s.state === "failed" ? "cadmium" : s.state === "done" ? "clover" : "cobalt";
        const o = open[s.id] || s.state === "stopped";
        return (
          <div key={s.id} className={`drow2 ${s.state}`} data-testid={`deck-step-${s.id}`} data-state={s.state} style={hv(hue)}>
            <button onClick={() => setOpen({ ...open, [s.id]: !open[s.id] })} aria-expanded={!!o} disabled={s.state === "pending"}>
              <span className="dsi">
                {s.state === "running" ? (
                  <i className="pulsedot" />
                ) : (
                  <Icon n={s.state === "done" ? "check" : s.state === "stopped" || s.state === "failed" ? "alert" : s.icon} />
                )}
              </span>
              <span className="dst">{s.title}</span>
              {s.state === "running" && s.log && <span className="dlive">{s.log}</span>}
              <span className="grow" />
              {s.dur && <span className="chipx">{s.dur}</span>}
              {s.state === "running" && <span className="chipx live">live</span>}
              {s.state === "pending" && <span className="chipx">queued</span>}
            </button>
            {o && s.state !== "pending" && (
              <div className="dxb">
                {s.state === "stopped" && <p data-testid="deck-plain">{plain}</p>}
                {s.log && s.state !== "running" && (
                  <div className="dlog">
                    <span className="lt">{s.log}</span>
                  </div>
                )}
                {s.state === "stopped" && onOption && (
                  <div className="dopt2">
                    {[
                      ["resume", "Clean caches and resume"],
                      ["analyse", "Analyse the 91"],
                      ["keep", "Leave stopped"],
                    ].map(([k, l]) => (
                      <button
                        key={k}
                        className={`btn sm${options === k ? " primary" : ""}`}
                        disabled={!!options && options !== k}
                        onClick={() => onOption(k)}
                      >
                        {options === k && <Icon n="check" />}
                        {l}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
function DeckBig({
  title,
  steps,
  plain,
  onOption,
  options,
  compact = false,
}: {
  title?: string;
  steps: DeckStep[];
  plain?: string;
  onOption?: (k: string) => void;
  options?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { activity } = useDesign();
  const cur = steps.findIndex((s) => s.state === "running" || s.state === "stopped" || s.state === "failed");
  const allDone = steps.every((s) => s.state === "done");
  const total = steps.length;
  const done = steps.filter((s) => s.state === "done").length;
  return (
    <section className={`deck${allDone ? " alldone" : ""}${compact ? " compact" : ""}`} data-testid="deck" aria-label={title ?? "Steps"}>
      {title && (
        <header className="dkh">
          <h4>{title}</h4>
          <span className="dkn">
            {done}/{total}
          </span>
        </header>
      )}
      <div className="stack">
        {steps.map((s, i) => {
          const isCur = i === cur;
          const col = s.state === "done" || s.state === "pending" || (!isCur && !open[s.id]);
          const hue: Hue =
            s.state === "stopped" || s.state === "failed" ? "cadmium" : (s.hue ?? (s.state === "done" ? "clover" : "cobalt"));
          return (
            <div
              key={s.id}
              className={`dstep ${s.state}${col && !isCur ? " line" : " cur"}`}
              data-testid={`deck-step-${s.id}`}
              data-state={s.state}
              style={{ ...hv(hue), ["--i" as string]: i }}
            >
              <button
                className="dsh"
                onClick={() => setOpen((o) => ({ ...o, [s.id]: !o[s.id] }))}
                aria-expanded={isCur || !!open[s.id]}
                disabled={s.state === "pending"}
              >
                <span className="dsi">
                  <Icon n={s.state === "done" ? "check" : s.state === "stopped" || s.state === "failed" ? "alert" : s.icon} />
                </span>
                <span className="dst">{s.title}</span>
                <span className="grow" />
                {s.dur && <span className="dsd">{s.dur}</span>}
                {s.state === "running" && <span className="dsd live">live</span>}
                {s.state === "pending" && <span className="dsd">queued</span>}
              </button>
              {(isCur || open[s.id]) && s.state !== "pending" && (
                <div className="dsb">
                  {s.state === "running" && activity === "pills" && (
                    <div className="dmx">
                      <Dots pattern="wave" cols={78} rows={7} h={50} hue={hue} className="wide" label={`${s.title} activity`} />
                    </div>
                  )}
                  {s.state === "stopped" && (
                    <div className="dstop">
                      <Dots pattern="check" cols={9} rows={9} h={34} hue="cadmium" />
                      <p data-testid="deck-plain">{plain}</p>
                    </div>
                  )}
                  {s.log && (
                    <div className="dlog">
                      <span className="dts">{stamp(i)}</span>
                      <span className="lt">{s.log}</span>
                    </div>
                  )}
                  {s.state === "stopped" && onOption && (
                    <div className="dopt2">
                      {[
                        ["resume", "Clean caches and resume"],
                        ["analyse", "Analyse the 91"],
                        ["keep", "Leave stopped"],
                      ].map(([k, l]) => (
                        <button
                          key={k}
                          className={`btn sm${options === k ? " primary" : ""}`}
                          disabled={!!options && options !== k}
                          onClick={() => onOption(k)}
                        >
                          {options === k && <Icon n="check" />}
                          {l}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
export { VerbPill };
