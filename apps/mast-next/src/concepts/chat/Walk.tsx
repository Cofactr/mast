import { useEffect, useRef, useState } from "react";
import { Icon } from "../../ui";
import { MAP_EDGES, MAP_NODES, WALK } from "../common/data";

const NW = 150,
  NH = 52;
const nd = (id: string) => MAP_NODES.find((n) => n.id === id)!;
const GROUPS = [
  { id: "mcp", label: "MCP tools", x: 6, y: 18, w: 340, h: 290 },
  { id: "ui", label: "Mast UI", x: 556, y: 18, w: 340, h: 290 },
];
/** Walkthrough mode: step list on the left, a map on the right that highlights the current step. */
export function Walkthrough() {
  const [i, setI] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const s = WALK[i];
  const cur = nd(s.node);
  useEffect(() => {
    root.current?.focus();
  }, []);
  const go = (d: number) => setI((x) => Math.max(0, Math.min(WALK.length - 1, x + d)));
  return (
    <div
      className="cx-walk"
      data-testid="walkthrough"
      ref={root}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "j" || e.key === "ArrowDown" || e.key === "ArrowRight") {
          go(1);
          e.preventDefault();
        }
        if (e.key === "k" || e.key === "ArrowUp" || e.key === "ArrowLeft") {
          go(-1);
          e.preventDefault();
        }
      }}
    >
      <aside className="cx-ws">
        <div className="cx-wq">
          How does a test result become a card?<small>{WALK.length} steps · read from the diff · synthetic</small>
        </div>
        <div className="cx-wc">
          <button aria-label="Previous step" onClick={() => go(-1)}>
            <Icon n="chevron" className="flip" />
          </button>
          <b data-testid="walk-pos">
            {i + 1} / {WALK.length}
          </b>
          <button aria-label="Next step" data-testid="walk-next" onClick={() => go(1)}>
            <Icon n="chevron" />
          </button>
        </div>
        <ol>
          {WALK.map((x, n) => (
            <li key={n} className={n === i ? "on" : n < i ? "seen" : ""} data-testid={`walk-step-${n}`}>
              <button onClick={() => setI(n)}>
                <span>{n + 1}</span>
                {x.title}
              </button>
              {n === i && (
                <p>
                  {x.body}
                  {x.file && <code>{x.file}</code>}
                </p>
              )}
            </li>
          ))}
        </ol>
      </aside>
      <div className="cx-map" data-testid="walk-map" data-node={s.node}>
        <svg viewBox="0 0 900 330" role="img" aria-label="Map of the diff">
          {GROUPS.map((g) => (
            <g key={g.id}>
              <rect className="grp" x={g.x} y={g.y} width={g.w} height={g.h} rx="14" />
              <text className="gl" x={g.x + 14} y={g.y + 22}>
                {g.label}
              </text>
            </g>
          ))}
          <rect className="grp eng" x="176" y="150" width="380" height="162" rx="14" />
          <text className="gl" x="560" y="170" textAnchor="end">
            Engine
          </text>
          {MAP_EDGES.map(([a, b]) => {
            const A = nd(a),
              B = nd(b);
            const on = s.edge && s.edge[0] === a && s.edge[1] === b;
            return (
              <path
                key={a + b}
                className={`edge${on ? " on" : ""}`}
                d={`M${A.x + NW},${A.y + NH / 2} C${A.x + NW + 40},${A.y + NH / 2} ${B.x - 40},${B.y + NH / 2} ${B.x},${B.y + NH / 2}`}
              />
            );
          })}
          {MAP_NODES.map((n) => (
            <g key={n.id} className={`node${n.id === s.node ? " on" : ""}`} transform={`translate(${n.x},${n.y})`} data-node={n.id}>
              <rect width={NW} height={NH} rx="8" />
              <text x="12" y="22" className="nl">
                {n.label}
              </text>
              <text x="12" y="40" className="ns">
                {n.sub}
              </text>
            </g>
          ))}
          <circle className="pin" cx={cur.x + NW} cy={cur.y} r="9" />
          <text className="pn" x={cur.x + NW} y={cur.y + 4} textAnchor="middle">
            {i + 1}
          </text>
        </svg>
        <div className="cx-wnote">
          <b>{s.title}</b>
        </div>
      </div>
    </div>
  );
}
