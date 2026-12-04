import { useEffect, useRef, useState } from "react";
import { Icon } from "../../../ui";
import { useDomain } from "../../../api/domain";
import { isGate, modelOf, type Step } from "../proj/model";
import { PROJECTS, seedsOf, stateOf, type ItemSeed } from "../proj/sim";
import type { NodeF, Problem, WfFile } from "./schema";
import { useWf, wf } from "./store";

/** The project drawn from its workflow file: an orchestrator band, the steps before the items, one lane per item in flight (the per-item body, top to bottom), and the steps after. Nothing here names a Northwind step. */
type St = "done" | "working" | "needs" | "waiting" | "held" | "future";
const NW = 150,
  GAP = 16;
const hOf = (n: NodeF) => (n.board || isGate(n) ? 44 : 30);
export function LaneGraph({
  name,
  f,
  problems,
  onOpenAsk,
  edit,
}: {
  name: string;
  f: WfFile;
  problems: Problem[];
  onOpenAsk?: (id: string) => void;
  edit?: boolean;
}) {
  const S = useWf();
  const sel = S.sel;
  const w = useDomain();
  const box = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(1);
  const M = modelOf(f);
  const pid = Object.values(PROJECTS).find((p) => p.doc === name)?.id;
  const seeds: ItemSeed[] = pid ? seedsOf(w, pid) : [{ id: "item", title: "one item", at: "implement", flags: {} }];
  const memo = {};
  const inflight = seeds.filter((s) => s.at !== "merged").slice(0, 4);
  const lanes = inflight.length ? inflight : seeds.slice(0, 1);
  const bad = (id: string) => problems.some((q) => q.node === id);
  const n = Math.max(1, lanes.length);
  const fan = M.fan;
  const preW = M.pre.length ? 230 : 0;
  const docs = f.docs ?? [];
  const preSide = M.pre.flatMap((s) =>
    Object.keys(f.nodes)
      .filter((id) =>
        f.edges.some((e) => e.from === s.id && e.to === id && !e.loop && f.nodes[id].kind === "gate" && !M.pre.some((x) => x.id === id)),
      )
      .map((id) => ({ host: s.id, id })),
  );
  const sideW = docs.length || preSide.length ? 290 : 0;
  const itemsW = n * 195 + 24;
  const postW = M.post.length ? 230 : 0;
  const px = 20,
    sx = px + (preW ? preW + 22 : 0),
    ix = sx + (sideW ? sideW + 22 : 0),
    tx = ix + itemsW + 22;
  const FY = 110;
  const W = (postW ? tx + postW : ix + itemsW) + 40;
  // one lane's vertical structure: the same for every lane, so steps line up across lanes
  const rows: { step: Step; y: number; h: number; side?: string }[] = [];
  let y = FY + 112;
  const groups: { y0: number; y1: number; text: string; flag: string }[] = [];
  let open: { y0: number; text: string; flag: string } | null = null;
  M.body.forEach((s) => {
    const wh = s.node.when;
    if (wh && !open) open = { y0: y, text: wh.text, flag: wh.flag };
    if (!wh && open) {
      groups.push({ y0: open.y0, y1: y - 6, text: open.text, flag: open.flag });
      open = null;
    }
    const h = hOf(s.node);
    rows.push({ step: s, y, h, side: M.side[s.id] });
    y += h + (M.side[s.id] ? 36 : GAP + 4);
  });
  if (open) {
    const o = open as { y0: number; text: string; flag: string };
    groups.push({ y0: o.y0, y1: y - 6, text: o.text, flag: o.flag });
  }
  const endY = y;
  const Ht = Math.max(endY + 90, FY + 120 + M.pre.length * 92 + 120, docs.length * 86 + FY + 140);
  useEffect(() => {
    const el = box.current?.parentElement;
    if (!el) return;
    const f2 = () => setK(Math.max(1, Math.min(1, (el.clientWidth - 16) / W)));
    f2();
    const ro = new ResizeObserver(f2);
    ro.observe(el);
    return () => ro.disconnect();
  }, [W]);
  const stOf = (seed: ItemSeed, s: Step): { st: St; ask?: string } => {
    if (!pid) return { st: "future" };
    const it = stateOf(w, pid, M, seed, memo);
    if (it.blocked) return { st: "future" };
    if (it.done.has(s.id)) return { st: "done" };
    if (it.cur?.id === s.id) {
      if (isGate(s.node)) {
        return it.ask && !it.ask.res ? { st: "needs", ask: it.ask.id } : { st: "future" };
      }
      return it.sideAsk ? { st: "needs", ask: it.sideAsk.id } : { st: "working" };
    }
    return { st: "future" };
  };
  const node = (
    id: string,
    nd: NodeF,
    x: number,
    yy: number,
    ww: number,
    hh: number,
    st: St,
    tid?: string,
    ask?: string,
    primary = true,
  ) => {
    const tp =
      !!nd.tp &&
      ["approve", "choose", "ask", "review", "handoff", "answer"].includes(nd.tp) &&
      (nd.kind !== "gate" || (nd.approve?.by ?? "you") === "you");
    const tpName = nd.tp === "handoff" ? "you merge" : nd.tp === "answer" ? "answer" : nd.tp;
    return (
      <button
        key={`${id}${tid ?? ""}`}
        className={`lcn k-${nd.kind}${ww >= 180 ? " wide" : ""}${tp ? " tp" : ""} st-${st}${sel?.t === "node" && sel.id === id ? " sel" : ""}${bad(id) ? " bad" : ""}${hh <= 30 ? " pill" : ""}`}
        style={{ left: x, top: yy, width: ww, height: hh }}
        data-testid={primary ? `wn-${id}` : `wn-${id}@${tid}`}
        data-node={id}
        data-lane={tid ?? ""}
        data-state={st}
        data-tp={tp}
        data-bad={bad(id)}
        title={nd.title}
        onClick={() => {
          wf.select({ t: "node", id });
          if (st === "needs" && ask && onOpenAsk) onOpenAsk(ask);
        }}
      >
        {tp && <i className="mn-wdot lc-flag" />}
        <b>{hh <= 30 ? (nd.short ?? nd.title) : ww < 170 ? (nd.short ?? nd.title) : nd.title}</b>
        {hh > 30 && <span>{tp ? tpName : (nd.sub ?? "")}</span>}
      </button>
    );
  };
  const arrow = (key: string, pts: [number, number][], cls = "", label?: { t: string; x: number; y: number; rot?: boolean }) => (
    <g key={key} className={`lc-e ${cls}`}>
      <path d={pts.map(([x, yy], i) => `${i ? "L" : "M"}${x},${yy}`).join(" ")} markerEnd="url(#lca)" />
      {label && (
        <text x={label.x} y={label.y} transform={label.rot ? `rotate(-90 ${label.x} ${label.y})` : undefined}>
          {label.t}
        </text>
      )}
    </g>
  );
  const frameTop = FY;
  const framesDef: { id: string; title: string; sub: string; x: number; w: number }[] = [
    ...(preW ? [{ id: "planning", title: M.pre[0]?.node.short ?? M.pre[0]?.node.title ?? "First steps", sub: "", x: px, w: preW }] : []),
    ...(sideW ? [{ id: "side", title: `Beside ${M.pre[0]?.node.short ?? "the first steps"}`, sub: "", x: sx, w: sideW }] : []),
    { id: "items", title: fan?.node.title ?? "Items", sub: "", x: ix, w: itemsW },
    ...(postW ? [{ id: "post", title: "After every item is merged", sub: "", x: tx, w: postW }] : []),
  ];
  const fh = Math.max(endY - FY + 60, 380);
  const bandX = px,
    bandW = W - 80;
  const lastLane = lanes.length - 1;
  return (
    <div className="lc" ref={box} style={{ width: W, height: Ht, zoom: k }} data-testid="lane-canvas" data-zoom={k.toFixed(2)}>
      <div
        className="lc-band"
        data-testid="orch-band"
        style={{ left: bandX, top: 10, width: bandW, height: 34 }}
        title={`Starts from: ${f.trigger.kind === "none" ? "your request, which the coordinator splits into work items" : (f.trigger.source ?? "a manual run")}.`}
        onClick={() => wf.select({ t: "trigger", id: "trigger" })}
      >
        <b>{f.orchestrator ?? "Orchestrator: watching, never approves for you"}</b>
      </div>
      {framesDef.map((fr) => (
        <section
          key={fr.id}
          className={`lc-frame f-${fr.id}${fr.id === "side" ? " side" : ""}`}
          data-testid={`frame-${fr.id}`}
          style={{
            left: fr.x,
            top: frameTop,
            width: fr.w,
            height: fr.id === "items" ? fh : fr.id === "post" || fr.id === "planning" || fr.id === "side" ? fh : fh,
          }}
        >
          <header>
            <b>{fr.title}</b>
          </header>
        </section>
      ))}
      <svg className="lc-svg" width={W} height={Ht} aria-hidden="false">
        <defs>
          <marker id="lca" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
          </marker>
        </defs>
        {framesDef
          .filter((fr) => fr.id !== "side")
          .map((fr) => {
            const cx = fr.x + fr.w / 2;
            return (
              <g key={fr.id} data-testid={`spoke-${fr.id}`}>
                {arrow(
                  `s${fr.id}`,
                  [
                    [cx - 12, 44],
                    [cx - 12, frameTop],
                  ],
                  "spoke",
                  { t: "starts", x: cx - 18, y: 82 },
                )}
                {arrow(
                  `r${fr.id}`,
                  [
                    [cx + 12, frameTop],
                    [cx + 12, 44],
                  ],
                  "spoke",
                  { t: "reports", x: cx + 18, y: 82 },
                )}
              </g>
            );
          })}
        {M.pre.slice(0, -1).map((s, i) =>
          arrow(
            `pre${s.id}`,
            [
              [px + 16 + NW / 2 + 12, FY + 56 + i * 92 + hOf(s.node)],
              [px + 16 + NW / 2 + 12, FY + 56 + (i + 1) * 92],
            ],
            "",
            i === 0
              ? { t: (s.node.outcomes?.[0] ?? "done").replace(/_/g, " "), x: px + 16 + NW / 2 + 20, y: FY + 56 + i * 92 + hOf(s.node) + 22 }
              : undefined,
          ),
        )}
        {preSide.map((p) => {
          const i = M.pre.findIndex((s) => s.id === p.host);
          const yy = FY + 56 + i * 92 + 20;
          return (
            <g key={p.id}>
              {arrow(`ps${p.id}`, [
                [px + 16 + NW + 36, yy],
                [sx + 16, yy + 8],
              ])}
              {arrow(
                `pb${p.id}`,
                [
                  [sx + 16, yy + 36],
                  [px + 16 + NW + 36, yy + 30],
                ],
                "open loop",
              )}
            </g>
          );
        })}
        {docs.map((d, j) => {
          const hi = M.pre.findIndex((s) => s.id === d.step);
          const hy = FY + 56 + Math.max(0, hi) * 92 + 26;
          const dy = FY + 150 + j * 86 + 25;
          return (
            <g key={d.id} className="lc-e doclink" data-testid="doclink" data-from={d.step} data-to={d.id} data-mode={d.mode}>
              <path
                d={`M${px + 16 + NW + 36},${hy} L${sx - 10},${hy} L${sx - 10},${dy} L${sx + 16},${dy}`}
                markerEnd={d.mode !== "read" ? "url(#lca)" : undefined}
              />
            </g>
          );
        })}
        {M.pre.length > 0 &&
          fan &&
          arrow(
            "prefan",
            [
              [px + 16 + NW / 2 + 12, FY + 56 + (M.pre.length - 1) * 92 + hOf(M.pre[M.pre.length - 1].node)],
              [px + 16 + NW / 2 + 12, FY + fh - 14],
              [ix, FY + fh - 14],
            ],
            "",
            { t: `${fan.node.title.toLowerCase()} are created from the source`, x: px + 24, y: FY + fh - 20 },
          )}
        {lanes.map((seed, i) => {
          const lx = ix + 16 + i * 195;
          const flags = seed.flags ?? {};
          const vis = rows.filter((r) => !r.step.node.when || flags[r.step.node.when.flag]);
          return (
            <g key={seed.id} data-testid={`lane-edges-${seed.id}`}>
              {vis.slice(0, -1).map((r, j) => {
                const nx = vis[j + 1];
                return arrow(
                  `${seed.id}-${r.step.id}`,
                  [
                    [lx + 26, r.y + r.h + (r.side ? 32 : 0)],
                    [lx + 26, nx.y],
                  ],
                  "",
                  i === 0 && isGate(r.step.node)
                    ? { t: (r.step.node.outcomes?.[0] ?? "done").replace(/_/g, " "), x: lx + 32, y: nx.y - 5 }
                    : undefined,
                );
              })}
              {vis.length > 0 &&
                arrow(
                  `${seed.id}-end`,
                  [
                    [lx + 26, vis[vis.length - 1].y + vis[vis.length - 1].h],
                    [lx + 26, endY],
                  ],
                  "",
                )}
              {Object.entries(M.back).map(([from, to], bi) => {
                const a = vis.find((r) => r.step.id === from),
                  b = vis.find((r) => r.step.id === to);
                if (!a || !b) return null;
                const xx = lx + NW + 14 + 2 + bi * 9;
                return arrow(
                  `${seed.id}-b${from}`,
                  [
                    [lx + NW, a.y + 22],
                    [xx, a.y + 22],
                    [xx, b.y + 22],
                    [lx + NW, b.y + 22],
                  ],
                  "open loop",
                  i === lastLane
                    ? {
                        t: `${(M.f.edges.find((e) => e.from === from && e.loop && e.to === to)?.on ?? "changes").replace(/_/g, " ")} → back to ${M.f.nodes[to].short ?? M.f.nodes[to].title}`,
                        x: xx + 8,
                        y: (a.y + b.y) / 2 + 60,
                        rot: true,
                      }
                    : undefined,
                );
              })}
              {rows
                .filter((r) => r.step.node.when && !flags[r.step.node.when.flag])
                .slice(0, 1)
                .map((r) =>
                  arrow(
                    `${seed.id}-skip`,
                    [
                      [lx + 26, FY + 96],
                      [lx + 26, r.y + 24],
                    ],
                    "dim",
                    { t: `no ${r.step.node.when!.text.toLowerCase()}: skips`, x: lx + 34, y: r.y + 14 },
                  ),
                )}
            </g>
          );
        })}
        {M.post.slice(0, -1).map((s, i) =>
          arrow(`post${s.id}`, [
            [tx + 16 + NW / 2, FY + 56 + i * 92 + hOf(s.node)],
            [tx + 16 + NW / 2, FY + 56 + (i + 1) * 92],
          ]),
        )}
        {M.post.length > 0 &&
          arrow(
            "toPost",
            [
              [ix + itemsW, FY + 70],
              [tx + 16, FY + 70],
            ],
            "",
            { t: "every item merged", x: ix + itemsW + 2, y: FY + 62 },
          )}
      </svg>
      {M.pre.map((s, i) => node(s.id, s.node, px + 16, FY + 56 + i * 92, NW + 24, 52, "done"))}
      {preSide.map((p) => {
        const i = M.pre.findIndex((s) => s.id === p.host);
        return node(p.id, f.nodes[p.id], sx + 16, FY + 56 + i * 92 + 8, 258, 44, "future");
      })}
      {docs.map((d, j) => (
        <div
          key={d.id}
          className={`lc-doc${d.art ? " art" : ""}`}
          data-testid={d.id.startsWith("doc-") ? d.id : `doc-${d.id}`}
          style={{ left: sx + 16, top: FY + 150 + j * 86, width: 258, height: 50 }}
        >
          <Icon n="file" />
          <b>{d.title}</b>
          <span>{d.note}</span>
        </div>
      ))}
      {M.post.map((s, i) => node(s.id, s.node, tx + 16, FY + 56 + i * 92, NW + 24, 52, "future"))}
      {groups.map((g, gi) =>
        lanes.map((seed, i) =>
          (seed.flags ?? {})[g.flag] ? (
            <div
              key={`g${gi}${i}`}
              className="lc-design"
              data-testid={`design-${seed.id}`}
              style={{ left: ix + 16 + i * 195 - 8, top: g.y0 - 20, width: NW + 38, height: g.y1 - g.y0 + 26 }}
            >
              <small>{g.text} only</small>
            </div>
          ) : null,
        ),
      )}
      {lanes.map((seed, i) => {
        const lx = ix + 16 + i * 195;
        const flags = seed.flags ?? {};
        const it = pid ? stateOf(w, pid, M, seed, memo) : null;
        const needs = it && ((it.ask && !it.ask.res) || it.sideAsk);
        return (
          <div key={seed.id} data-testid={`lane-${seed.id}`}>
            <div className={`lc-lane${needs ? " needs" : ""}`} style={{ left: lx, top: FY + 56, width: NW + 24, height: 40 }}>
              <b>{seed.id}</b>
              <span>{seed.title}</span>
              {seed.dep && <em>after {seed.dep}</em>}
            </div>
            {rows
              .filter((r) => !r.step.node.when || flags[r.step.node.when.flag])
              .map((r) => {
                const s = stOf(seed, r.step);
                return (
                  <div key={r.step.id}>
                    {node(r.step.id, r.step.node, lx, r.y, NW, r.h, s.st, seed.id, s.ask, i === 0)}
                    {r.side &&
                      (() => {
                        const sid = r.side!;
                        const side = f.nodes[sid];
                        const sa = it?.sideAsk;
                        return node(sid, side, lx + 72, r.y + r.h + 4, 78, 24, sa ? "needs" : "future", seed.id, sa?.id, i === 0);
                      })()}
                    {edit && i === 0 && (
                      <span className="lc-move" style={{ left: lx + NW - 46, top: r.y - 14 }}>
                        <button
                          data-testid={`move-earlier-${r.step.id}`}
                          aria-label={`Move ${r.step.node.title} earlier`}
                          title="Move earlier"
                          disabled={r.step.idx === 0}
                          onClick={() => wf.moveStep(name, r.step.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          data-testid={`move-later-${r.step.id}`}
                          aria-label={`Move ${r.step.node.title} later`}
                          title="Move later"
                          disabled={r.step.idx === M.body.length - 1}
                          onClick={() => wf.moveStep(name, r.step.id, 1)}
                        >
                          ↓
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            <div className="lc-end" style={{ left: lx + 6, top: endY, width: NW - 12, height: 26 }}>
              Merged
            </div>
          </div>
        );
      })}
      {(() => {
        const known = new Set([
          ...M.pre.map((s) => s.id),
          ...M.body.map((s) => s.id),
          ...M.post.map((s) => s.id),
          ...Object.values(M.side),
          ...preSide.map((p) => p.id),
          ...(fan ? [fan.id] : []),
        ]);
        const extras = Object.entries(f.nodes).filter(([id, nd]) => !known.has(id) && nd.kind !== "end");
        return extras.length > 0 ? (
          <div
            className="lc-extras"
            data-testid="lc-extras"
            style={{ left: Math.max(bandX + 330, bandX + bandW - 520), top: 14, zIndex: 3 }}
          >
            <span>Added steps</span>
            {extras.map(([id, nd]) => (
              <button
                key={id}
                className={`lc-extra${sel?.t === "node" && sel.id === id ? " sel" : ""}`}
                data-testid={`wn-${id}`}
                onClick={() => wf.select({ t: "node", id })}
              >
                {nd.title}
              </button>
            ))}
          </div>
        ) : null;
      })()}
      <p className="lc-legend" data-testid="lane-legend" style={{ left: ix, top: FY + fh - 22 }}>
        <i className="mn-wdot" /> marks where you act.{" "}
        {lanes.length < seeds.filter((x) => x.at !== "merged").length
          ? `Showing ${lanes.length} items in progress; the rest are on the Board. `
          : ""}
        Dashed arrows are loops you are part of.
      </p>
    </div>
  );
}
