import { useEffect, useMemo, useRef, useState } from "react";
import type { ElkNode } from "elkjs/lib/elk-api";
import { Icon } from "../../../ui";
import { useDomain } from "../../../api/domain";
import { isGate, modelOf, type Step } from "../proj/model";
import { seedsOf, stateOf, type ItemSeed } from "../proj/sim";
import type { NodeF, Problem, WfFile } from "./schema";
import { laneGraphModel, type LaneGraphModel, type LaneSizes } from "./laneGraphModel";
import { laneLayoutCalls, layoutLanes } from "./laneLayout";
import { useWf, wf } from "./store";

type Rect = { x: number; y: number; width: number; height: number };
type St = "done" | "working" | "needs" | "future";

/** Measure the same title styles used by the graph, once per definition and width. */
function measure(f: WfFile, seeds: ItemSeed[], width: number): LaneSizes {
  const sizes: LaneSizes = {};
  const host = document.createElement("div");
  host.className = "lc lc-measure";
  host.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none";
  document.body.appendChild(host);
  const nodeWidth = Math.max(150, Math.min(220, Math.floor((width - 100) / 4)));
  const title = (className: string, text: string, w: number) => {
    const el = document.createElement("div");
    el.className = className;
    el.style.cssText = `position:static;box-sizing:border-box;width:${w}px;height:auto;min-height:42px`;
    const bold = document.createElement("b");
    bold.textContent = text;
    el.appendChild(bold);
    host.appendChild(el);
    const height = Math.ceil(el.getBoundingClientRect().height);
    el.remove();
    return { width: w, height };
  };
  for (const [id, node] of Object.entries(f.nodes)) sizes[`node:${id}`] = title("lcn", node.title, nodeWidth);
  for (const doc of f.docs ?? []) sizes[`doc:${doc.id}`] = title("lc-doc", doc.title, nodeWidth);
  seeds.forEach((seed, index) => {
    sizes[`item:${index}`] = title("lc-lane", `${seed.id} ${seed.title}`, nodeWidth);
  });
  const text = document.createElement("span");
  text.style.cssText = "font:11px var(--font);white-space:nowrap";
  host.appendChild(text);
  for (const outcome of new Set(f.edges.map((edge) => edge.on).filter(Boolean))) {
    text.textContent = outcome;
    sizes[`label:${outcome}`] = { width: Math.ceil(text.getBoundingClientRect().width) + 6, height: 16 };
  }
  host.remove();
  return sizes;
}

function positions(root: ElkNode): Record<string, Rect> {
  const found: Record<string, Rect> = {};
  const visit = (node: ElkNode, ox: number, oy: number) => {
    const x = ox + (node.x ?? 0),
      y = oy + (node.y ?? 0);
    found[node.id] = { x, y, width: node.width ?? 0, height: node.height ?? 0 };
    node.children?.forEach((child) => visit(child, x, y));
  };
  visit(root, 0, 0);
  return found;
}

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
  const selection = useWf().sel;
  const domain = useDomain();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);
  const [result, setResult] = useState<{ model: LaneGraphModel; layout: ElkNode; calls: number }>();
  const model = useMemo(() => modelOf(f), [f]);
  const pid = domain.standIn.projectMeta.find((project) => project.workflowDoc === name)?.id;
  const seeds = pid ? seedsOf(domain, pid) : [];
  const inflight = seeds.filter((seed) => seed.at !== "merged");
  const visible = inflight.slice(0, 4);
  const shapeKey = JSON.stringify(visible.map(({ id, title, flags }) => ({ id, title, flags })));
  const definitionKey = JSON.stringify(f);
  useEffect(() => {
    const element = container.current?.parentElement;
    if (!element) return;
    const update = () => setWidth(Math.max(320, element.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let cancelled = false;
    const model = laneGraphModel(f, visible, measure(f, visible, width), width);
    const start = performance.now();
    layoutLanes(model.graph)
      .then((layout) => {
        if (!cancelled) setResult({ model, layout, calls: laneLayoutCalls() });
        performance.measure("lane-layout", { start, end: performance.now() });
      })
      .catch((error: unknown) => console.error("Workflow layout failed", error));
    return () => {
      cancelled = true;
    };
    // The serialized keys contain all shape-changing definition and item data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definitionKey, shapeKey, width]);
  const position = result ? positions(result.layout) : {};
  const H = result?.layout.height ?? 200;
  const W = result?.layout.width ?? width;
  const source = pid && domain.source === "next" ? undefined : f.trigger.source;
  const state = (seed: ItemSeed | undefined, step: Step | undefined): { st: St; ask?: string } => {
    if (!pid || !seed || !step) return { st: "future" };
    const item = stateOf(domain, pid, model, seed, {});
    if (item.blocked) return { st: "future" };
    if (item.done.has(step.id)) return { st: "done" };
    if (item.cur?.id === step.id) {
      if (isGate(step.node)) return item.ask && !item.ask.res ? { st: "needs", ask: item.ask.id } : { st: "future" };
      return item.sideAsk ? { st: "needs", ask: item.sideAsk.id } : { st: "working" };
    }
    return { st: "future" };
  };
  const rectStyle = (rect: Rect) => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });
  return (
    <div
      className="lc"
      ref={container}
      style={{ width: W, height: H + 38 }}
      data-testid="lane-canvas"
      data-layout-ready={!!result}
      data-layout-calls={result?.calls ?? 0}
    >
      {result && (
        <>
          {Object.entries(result.model.lanes).map(([id, lane]) => {
            const rect = position[id];
            if (!rect) return null;
            return (
              <section
                key={id}
                className={`lc-frame f-${id}${id === "side-lane" ? " side" : ""}`}
                data-testid={lane.testId}
                style={rectStyle(rect)}
              >
                <header>{lane.title && <b>{lane.title}</b>}</header>
                {id === "items-lane" && visible.length === 0 && <small className="lc-empty">No steps yet</small>}
              </section>
            );
          })}
          <svg className="lc-svg" width={W} height={H} aria-hidden="false">
            <defs>
              <marker id="lca" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
              </marker>
            </defs>
            {result.layout.edges?.map((edge) => {
              const info = result.model.edges[edge.id];
              return (
                <g
                  key={edge.id}
                  className={`lc-e${info?.loop ? " open loop" : ""}${info?.doc ? " doclink" : ""}${info?.spoke ? " spoke" : ""}`}
                  style={info?.loop ? { pointerEvents: "stroke" } : undefined}
                >
                  {info?.loop && info.outcome && <title>{info.outcome}</title>}
                  {edge.sections?.map((section) => (
                    <path
                      key={section.id}
                      d={[section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
                        .map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`)
                        .join(" ")}
                      markerEnd="url(#lca)"
                    />
                  ))}
                  {edge.labels?.map((label, index) => (
                    <text key={index} x={label.x} y={(label.y ?? 0) + (label.height ?? 0) - 3}>
                      {label.text}
                    </text>
                  ))}
                </g>
              );
            })}
          </svg>
          {Object.entries(result.model.elements).map(([id, element]) => {
            const rect = position[id];
            if (!rect) return null;
            if (element.type === "orchestrator")
              return (
                <div
                  key={id}
                  className="lc-band"
                  data-testid="orch-band"
                  style={rectStyle(rect)}
                  title={source}
                  onClick={() => wf.select({ t: "trigger", id: "trigger" })}
                >
                  <b>{source}</b>
                </div>
              );
            if (element.type === "doc")
              return (
                <div
                  key={id}
                  className={`lc-doc${element.doc.art ? " art" : ""}`}
                  data-testid={element.doc.id.startsWith("doc-") ? element.doc.id : `doc-${element.doc.id}`}
                  style={rectStyle(rect)}
                >
                  <Icon n="file" />
                  <b>{element.doc.title}</b>
                </div>
              );
            if (element.type === "item")
              return (
                <div key={id} data-testid={`lane-${element.seed.id}`} className="lc-lane" style={rectStyle(rect)}>
                  <b>{element.seed.id}</b>
                  <span>{element.seed.title}</span>
                </div>
              );
            const { node, nodeId, seed, step } = element;
            const status = state(seed, step);
            const tp =
              !!node.tp &&
              ["approve", "choose", "ask", "review", "handoff", "answer"].includes(node.tp) &&
              (node.kind !== "gate" || (node.approve?.by ?? "you") === "you");
            const bad = problems.some((problem) => problem.node === nodeId);
            return (
              <div key={id}>
                <button
                  className={`lcn k-${node.kind}${tp ? " tp" : ""} st-${status.st}${selection?.t === "node" && selection.id === nodeId ? " sel" : ""}${bad ? " bad" : ""}`}
                  style={rectStyle(rect)}
                  data-testid={element.primary === false ? `wn-${nodeId}@${seed?.id}` : `wn-${nodeId}`}
                  data-node={nodeId}
                  data-lane={seed?.id ?? ""}
                  data-state={status.st}
                  data-tp={tp}
                  data-bad={bad}
                  title={node.title}
                  onClick={() => {
                    wf.select({ t: "node", id: nodeId });
                    if (status.st === "needs" && status.ask) onOpenAsk?.(status.ask);
                  }}
                >
                  {tp && <i className="mn-wdot lc-flag" title="You act here" />}
                  <b>{node.title}</b>
                </button>
                {edit && step && seed && element.primary && (
                  <span className="lc-move" style={{ left: rect.x + rect.width - 46, top: rect.y - 14 }}>
                    <button
                      data-testid={`move-earlier-${nodeId}`}
                      aria-label={`Move ${node.title} earlier`}
                      title="Move earlier"
                      disabled={step.idx === 0}
                      onClick={() => wf.moveStep(name, nodeId, -1)}
                    >
                      ↑
                    </button>
                    <button
                      data-testid={`move-later-${nodeId}`}
                      aria-label={`Move ${node.title} later`}
                      title="Move later"
                      disabled={step.idx === model.body.length - 1}
                      onClick={() => wf.moveStep(name, nodeId, 1)}
                    >
                      ↓
                    </button>
                  </span>
                )}
              </div>
            );
          })}
          {visible.length < inflight.length && (
            <span className="lc-legend" data-testid="lane-count" style={{ left: 20, top: H + 10 }}>
              Showing {visible.length} items in progress; the rest are on the Board.
            </span>
          )}
        </>
      )}
    </div>
  );
}
