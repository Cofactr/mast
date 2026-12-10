import { useEffect, useMemo, useRef, useState } from "react";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { Icon } from "../../../ui";
import { useDomain } from "../../../api/domain";
import { isGate, modelOf, type Step } from "../proj/model";
import { seedsOf, stateOf, type ItemSeed, type ItemState } from "../proj/sim";
import type { NodeF, Problem, WfFile } from "./schema";
import { laneGraphModel, type LaneGraphModel, type LaneSizes } from "./laneGraphModel";
import { laneLayoutCalls, layoutLanes } from "./laneLayout";
import { useWf, wf } from "./store";
import { tabs } from "../tabs";

type Rect = { x: number; y: number; width: number; height: number };
const TEMPLATE_SEEDS: ItemSeed[] = [{ id: "template", title: "", at: "", flags: {} }];
type St = "done" | "working" | "needs" | "future";

function touchpoint(node: NodeF) {
  return (
    !!node.tp &&
    ["approve", "choose", "ask", "review", "handoff", "answer"].includes(node.tp) &&
    (node.kind !== "gate" || (node.approve?.by ?? "you") === "you")
  );
}

/** Measure the same title styles used by the graph, once per definition and width. */
function measure(f: WfFile, seeds: ItemSeed[], width: number, problems: Problem[], edit: boolean, fontScale: number): LaneSizes {
  const sizes: LaneSizes = {};
  const host = document.createElement("div");
  host.className = `mn lc lc-measure${edit ? " lc-edit-measure" : ""}`;
  host.style.cssText =
    "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;display:block;width:max-content;height:auto;min-height:0";
  host.style.setProperty("--lc-font-scale", String(fontScale));
  document.body.appendChild(host);
  const nodeWidth = edit ? 150 : Math.max(150, Math.min(220, Math.floor((width - 100) / 4)));
  const docsByStep = new Map<string, NonNullable<WfFile["docs"]>>();
  for (const doc of f.docs ?? []) docsByStep.set(doc.step, [...(docsByStep.get(doc.step) ?? []), doc]);
  const errorsByNode = new Map<string, string[]>();
  for (const problem of problems) if (problem.node) errorsByNode.set(problem.node, [...(errorsByNode.get(problem.node) ?? []), problem.msg]);
  const title = (className: string, text: string, w: number, subtitle?: string, docs: NonNullable<WfFile["docs"]> = [], errors: string[] = []) => {
    const el = document.createElement("div");
    el.className = className;
    el.style.cssText = `position:static;box-sizing:border-box;width:${w}px;height:auto;min-height:42px;flex:none`;
    if (className === "lc-doc") {
      const icon = document.createElement("i");
      icon.className = "i";
      el.appendChild(icon);
    }
    const bold = document.createElement("b");
    bold.textContent = text;
    el.appendChild(bold);
    if (docs.length) {
      const chips = document.createElement("div");
      chips.className = "lc-docs";
      for (const doc of docs) {
        const chip = document.createElement("span");
        chip.className = "lc-doc-chip";
        const icon = document.createElement("i");
        icon.className = "lc-doc-icon";
        chip.append(icon, document.createTextNode(doc.title));
        chips.appendChild(chip);
      }
      el.appendChild(chips);
    }
    if (subtitle !== undefined) {
      const detail = document.createElement("span");
      detail.textContent = subtitle;
      el.appendChild(detail);
    }
    for (const message of errors) { const detail = document.createElement("span"); detail.className = "lc-node-error"; detail.textContent = message; el.appendChild(detail); }
    host.appendChild(el);
    const height = Math.ceil(el.getBoundingClientRect().height + (edit ? 12 * fontScale : 0));
    el.remove();
    return { width: w, height };
  };
  for (const [id, node] of Object.entries(f.nodes))
    sizes[`node:${id}`] = title(`lcn${touchpoint(node) ? " tp" : ""}`, node.title, nodeWidth, undefined, docsByStep.get(id), errorsByNode.get(id));
  seeds.forEach((seed, index) => {
    sizes[`item:${index}`] = title("lc-lane", seed.id, nodeWidth, seed.title);
  });
  const text = document.createElement("span");
  text.style.cssText = `font:${11 * fontScale}px var(--font);white-space:nowrap;display:inline-block;width:max-content;flex:none`;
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

function laidOutEdges(root: ElkNode) {
  const edges: { edge: ElkExtendedEdge; x: number; y: number }[] = [];
  const visit = (node: ElkNode, ox: number, oy: number) => {
    const x = ox + (node.x ?? 0),
      y = oy + (node.y ?? 0);
    node.edges?.forEach((edge) => edges.push({ edge, x, y }));
    node.children?.forEach((child) => visit(child, x, y));
  };
  visit(root, 0, 0);
  return edges;
}

type CrossRoute = {
  id: string;
  from: string;
  to: string;
  fromLane: string;
  toLane: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  channel: number;
  label?: string;
  forward: boolean;
};

/** Draw only cross-lane edges from ELK's node positions; in-lane edges stay as ELK routed them. */
function crossLaneRoutes(model: LaneGraphModel, rects: Record<string, Rect>): CrossRoute[] {
  const lanes = Object.keys(model.lanes)
    .map((id) => ({ id, rect: rects[id] }))
    .filter((lane) => !!lane.rect)
    .sort((a, b) => a.rect.x - b.rect.x);
  const candidates: (CrossRoute & { gap: number; gapLeft: number; gapRight: number })[] = [];
  const outgoing = new Map<string, typeof model.crossEdges>();
  for (const edge of model.crossEdges) {
    const group = outgoing.get(edge.from) ?? [];
    group.push(edge);
    outgoing.set(edge.from, group);
  }
  for (const group of outgoing.values()) group.sort((a, b) => (rects[a.to]?.y ?? 0) - (rects[b.to]?.y ?? 0) || a.id.localeCompare(b.id));
  for (const edge of model.crossEdges) {
    const { id, from: fromId, to: toId, fromLane: fromLaneId, toLane: toLaneId } = edge;
    const from = rects[fromId],
      to = rects[toId],
      sourceLane = rects[fromLaneId],
      targetLane = rects[toLaneId];
    if (!from || !to || !sourceLane || !targetLane) continue;
    const targetIndex = lanes.findIndex((lane) => lane.id === toLaneId),
      sourceIndex = lanes.findIndex((lane) => lane.id === fromLaneId);
    if (targetIndex < 0 || sourceIndex < 0 || targetIndex === sourceIndex) continue;
    const forward = targetIndex > sourceIndex;
    const siblings = outgoing.get(fromId)!;
    let sy = from.y + (from.height * (siblings.indexOf(edge) + 1)) / (siblings.length + 1);
    const between = lanes.slice(Math.min(sourceIndex, targetIndex) + 1, Math.max(sourceIndex, targetIndex));
    if (between.some((lane) => sy > lane.rect.y && sy < lane.rect.y + lane.rect.height)) {
      const below = Math.max(...between.map((lane) => lane.rect.y + lane.rect.height)) + 4;
      const above = Math.min(...between.map((lane) => lane.rect.y)) - 4;
      if (below < from.y + from.height - 1) sy = Math.max(sy, below);
      else if (above > from.y + 1) sy = Math.min(sy, above);
    }
    const gap = forward ? targetIndex : sourceIndex;
    const preceding = lanes[gap - 1].rect;
    const following = lanes[gap].rect;
    candidates.push({
      id,
      from: fromId,
      to: toId,
      fromLane: fromLaneId,
      toLane: toLaneId,
      sx: forward ? from.x + from.width : from.x,
      sy,
      tx: forward ? to.x : to.x + to.width,
      ty: to.y + to.height / 2,
      channel: 0,
      label: edge.label,
      forward,
      gap,
      gapLeft: preceding.x + preceding.width,
      gapRight: following.x,
    });
  }
  const gapGroups = new Map<number, typeof candidates>();
  for (const route of candidates) {
    const group = gapGroups.get(route.gap) ?? [];
    group.push(route);
    gapGroups.set(route.gap, group);
  }
  for (const group of gapGroups.values()) {
    group.sort((a, b) => a.ty - b.ty || a.id.localeCompare(b.id));
    group.forEach((route, index) => {
      route.channel = (route.gapLeft + route.gapRight) / 2 + (index - (group.length - 1) / 2) * 10;
    });
  }
  return candidates;
}

export function LaneGraph({
  name,
  f,
  problems,
  onOpenAsk,
  edit,
  realProject = false,
}: {
  name: string;
  f: WfFile;
  problems: Problem[];
  onOpenAsk?: (id: string) => void;
  edit?: boolean;
  realProject?: boolean;
}) {
  const selection = useWf().sel;
  const domain = useDomain();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);
  const fontScale = edit ? Math.max(1, Math.min(2.5, 1600 / width)) : 1;
  const [result, setResult] = useState<{ model: LaneGraphModel; layout: ElkNode; calls: number; duration: number; width: number }>();
  const model = useMemo(() => modelOf(f), [f]);
  const pid = domain.standIn.projectMeta.find((project) => project.workflowDoc === name)?.id;
  const seeds = pid ? seedsOf(domain, pid) : TEMPLATE_SEEDS;
  const { inflight, visible, shapeKey } = useMemo(() => {
    const inflight = seeds.filter((seed) => seed.at !== "merged");
    const visible = inflight.slice(0, 4);
    return { inflight, visible, shapeKey: JSON.stringify(visible.map(({ id, title, flags }) => ({ id, title, flags }))) };
  }, [seeds]);
  const definitionKey = useMemo(() => JSON.stringify(f), [f]);
  const problemKey = useMemo(() => JSON.stringify(problems), [problems]);
  const docsByStep = useMemo(() => {
    const result = new Map<string, NonNullable<WfFile["docs"]>>();
    for (const doc of f.docs ?? []) result.set(doc.step, [...(result.get(doc.step) ?? []), doc]);
    return result;
  }, [f]);
  const problemNodes = useMemo(() => new Set(problems.map((problem) => problem.node)), [problems]);
  const problemsByNode = useMemo(() => {
    const result = new Map<string, Problem[]>();
    for (const problem of problems) if (problem.node) result.set(problem.node, [...(result.get(problem.node) ?? []), problem]);
    return result;
  }, [problems]);
  const itemStates = useMemo(() => {
    const memo: Record<string, ItemState> = {};
    if (pid) visible.forEach((seed) => stateOf(domain, pid, model, seed, memo));
    return memo;
  }, [domain, pid, model, visible]);
  useEffect(() => {
    const element = container.current?.parentElement;
    if (!element) return;
    const update = () => setWidth(Math.max(320, element.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const planner = pid ? domain.standIn.planners[pid] : undefined;
  const plannerChat = useMemo(
    () => (planner ? domain.core.global.chats.find((chat) => chat.id === planner.chatId) : undefined),
    [domain.core.global.chats, planner?.chatId],
  );
  const plannerStatus =
    plannerChat?.state === "working"
      ? "working"
      : plannerChat?.state === "waiting" || plannerChat?.state === "needs"
        ? "needs you"
        : plannerChat?.state === "error"
          ? "error"
          : "idle";
  const source = (pid || realProject) && domain.source === "next" ? undefined : f.trigger.source;
  useEffect(() => {
    let cancelled = false;
    setResult(undefined);
    const start = performance.now();
    const model = laneGraphModel(f, visible, measure(f, visible, width, edit ? problems : [], !!edit, fontScale), width, !!pid, source, !!edit);
    layoutLanes(model.graph, edit ? definitionKey : undefined)
      .then((layout) => {
        if (!cancelled) setResult({ model, layout, calls: laneLayoutCalls(), duration: performance.now() - start, width });
      })
      .catch((error: unknown) => console.error("Workflow layout failed", error));
    return () => {
      cancelled = true;
    };
    // The serialized keys contain all shape-changing definition and item data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definitionKey, shapeKey, width, pid, source, problemKey, edit]);
  const view = useMemo(() => {
    if (!result) return undefined;
    const groups = new Map<string, ReturnType<typeof laidOutEdges>>();
    const allEdges = laidOutEdges(result.layout);
    const rects = positions(result.layout);
    const routes = crossLaneRoutes(result.model, rects);
    for (const item of allEdges) {
      const info = result.model.edges[item.edge.id];
      if (info?.hidden) continue;
      const key = info?.spokeLane ? `spoke-${info.spokeLane}` : info?.lane ? `lane-edges-${info.lane}` : "other";
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    const elementGroups = new Map<string, [string, LaneGraphModel["elements"][string]][]>();
    const designs = new Map<string, Rect>();
    for (const entry of Object.entries(result.model.elements)) {
      const [id, element] = entry;
      const seed = element.type === "node" || element.type === "item" ? element.seed : undefined;
      const key = element.type === "node" && element.extra ? "lc-extras" : seed && pid ? `lane-${seed.id}` : "other";
      const group = elementGroups.get(key) ?? [];
      group.push(entry);
      elementGroups.set(key, group);
      if (element.type === "node" && seed && element.node.when && seed.flags?.[element.node.when.flag] && rects[id]) {
        const rect = rects[id],
          previous = designs.get(seed.id);
        if (!previous) designs.set(seed.id, { ...rect });
        else {
          const x = Math.min(previous.x, rect.x),
            y = Math.min(previous.y, rect.y);
          designs.set(seed.id, {
            x,
            y,
            width: Math.max(previous.x + previous.width, rect.x + rect.width) - x,
            height: Math.max(previous.y + previous.height, rect.y + rect.height) - y,
          });
        }
      }
    }
    return {
      positions: rects,
      edgeGroups: [...groups],
      routes,
      elementGroups: [...elementGroups],
      designs: [...designs],
      lanes: Object.entries(result.model.lanes),
    };
  }, [result, pid]);
  const position = view?.positions ?? {};
  const H = result?.layout.height ?? 200;
  const W = result?.layout.width ?? width;
  const zoom = edit ? Math.min(1, width / W) : 1;
  const state = (seed: ItemSeed | undefined, step: Step | undefined, nodeId: string): { st: St; ask?: string } => {
    if (!pid || !seed) return { st: "future" };
    const item = itemStates[seed.id];
    if (!item) return { st: "future" };
    if (!step) return item.sideAsk?.step === nodeId ? { st: "needs", ask: item.sideAsk.id } : { st: "future" };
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
      style={{ width: W, height: H + 38, zoom, "--lc-font-scale": fontScale } as React.CSSProperties}
      data-testid="lane-canvas"
      data-zoom={zoom.toFixed(2)}
      data-layout-ready={!!result}
      data-layout-calls={result?.calls ?? 0}
      data-layout-ms={result?.duration ?? 0}
      data-layout-width={result?.width ?? 0}
    >
      {result && (
        <>
          {view!.lanes.map(([id, lane]) => {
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
              </section>
            );
          })}
          {view!.designs.map(([id, rect]) => (
            <div
              key={id}
              className="lc-design"
              data-testid={`design-${id}`}
              style={{ left: rect.x - 8, top: rect.y - 8, width: rect.width + 16, height: rect.height + 16 }}
            />
          ))}
          <svg className="lc-svg" width={W} height={H} aria-hidden="false">
            <defs>
              <marker id="lca" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
              </marker>
            </defs>
            {view!.routes.map((route) => (
              <g
                key={`cross-${route.id}`}
                className="lc-e"
                data-edge-from={route.from}
                data-edge-to={route.to}
                data-edge-from-lane={route.fromLane}
                data-edge-to-lane={route.toLane}
                data-edge-part="whole"
                data-edge-route={route.id}
              >
                <path
                  d={`M${route.sx},${route.sy} L${route.channel},${route.sy} L${route.channel},${route.ty} L${route.tx},${route.ty}`}
                  markerEnd="url(#lca)"
                />
                {route.label && (
                  <text x={route.sx + (route.forward ? 5 : -5)} y={route.sy - 5} textAnchor={route.forward ? undefined : "end"}>
                    {route.label}
                  </text>
                )}
              </g>
            ))}
            {view!.edgeGroups.map(([group, edges]) => (
              <g key={group} data-testid={group === "other" ? undefined : group}>
                {edges.map(({ edge, x, y }) => {
                  const info = result.model.edges[edge.id];
                  if (info?.hidden) return null;
                  return (
                    <g
                      key={edge.id}
                      data-testid={info?.doc && (info.part === "source" || info.part === "whole") ? "doclink" : undefined}
                      data-edge-from={info?.fromNode}
                      data-edge-to={info?.toNode}
                      data-edge-from-lane={info?.fromLane}
                      data-edge-to-lane={info?.toLane}
                      data-edge-part={info?.part}
                      data-edge-route={info?.routeId}
                      data-from={info?.docFrom}
                      data-to={info?.docId}
                      data-mode={info?.docMode}
                      transform={`translate(${x} ${y})`}
                      className={`lc-e${info?.loop ? " open loop" : ""}${info?.doc ? " doclink" : ""}${info?.spoke ? " spoke" : ""}`}
                      style={info?.loop ? { pointerEvents: "stroke" } : undefined}
                    >
                      {info?.loop && info.outcome && <title>{info.loopTarget ? `${info.outcome} → ${info.loopTarget}` : info.outcome}</title>}
                      {edge.sections?.map((section) => (
                        <path
                          key={section.id}
                          d={(info?.reverse
                            ? [section.endPoint, ...(section.bendPoints ?? []).slice().reverse(), section.startPoint]
                            : [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
                          )
                            .map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`)
                            .join(" ")}
                          markerEnd={info?.terminal ? "url(#lca)" : undefined}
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
              </g>
            ))}
          </svg>
          {view!.elementGroups.map(([group, elements]) => (
            <div key={group} data-testid={group === "other" ? undefined : group}>
              {elements.map(([id, element]) => {
                const rect = position[id];
                if (!rect) return null;
                if (element.type === "orchestrator")
                  return planner && plannerChat ? (
                    <button
                      key={id}
                      className="lc-band"
                      data-testid="orch-band"
                      style={rectStyle(rect)}
                      onClick={() => tabs.open(`chat:${planner.chatId}`)}
                    >
                      <b>{plannerChat.name}</b>
                      <span className="lc-status"> · {plannerStatus}</span>
                    </button>
                  ) : (
                    <div key={id} className="lc-band" data-testid="orch-band" style={rectStyle(rect)}>
                      <b>Planner</b>
                    </div>
                  );
                if (element.type === "empty")
                  return (
                    <small key={id} className="lc-empty" data-graph-id={id} style={rectStyle(rect)}>
                      No steps yet
                    </small>
                  );
                if (element.type === "item")
                  return (
                    <div key={id} className="lc-lane" data-graph-id={id} style={rectStyle(rect)}>
                      <b>{element.seed.id}</b>
                      <span>{element.seed.title}</span>
                    </div>
                  );
                const { node, nodeId, seed, step } = element;
                const status = state(seed, step, nodeId);
                const tp = touchpoint(node);
                const bad = problemNodes.has(nodeId);
                const NodeElement = edit ? "div" : "button";
                return (
                  <div key={id}>
                    <NodeElement
                      className={`lcn k-${node.kind}${tp ? " tp" : ""} st-${status.st}${selection?.t === "node" && selection.id === nodeId ? " sel" : ""}${bad ? " bad" : ""}`}
                      style={rectStyle(rect)}
                      data-testid={element.primary === false ? `wn-${nodeId}@${seed?.id}` : `wn-${nodeId}`}
                      data-graph-id={id}
                      data-node={nodeId}
                      data-lane={seed?.id ?? ""}
                      data-state={status.st}
                      data-tp={tp}
                      data-bad={bad}
                      title={problemsByNode.get(nodeId)?.map((problem) => problem.msg).join("\n") || node.title}
                      role={edit ? "button" : undefined}
                      tabIndex={edit ? 0 : undefined}
                      onKeyDown={(event) => { if (edit && (event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) { event.preventDefault(); wf.select({ t: "node", id: nodeId }); } }}
                      onClick={() => {
                        wf.select({ t: "node", id: nodeId });
                        if (status.st === "needs" && status.ask) onOpenAsk?.(status.ask);
                      }}
                    >
                      {tp && <i className="mn-wdot lc-flag" title="You act here" />}
                      {edit && selection?.t === "node" && selection.id === nodeId && element.primary !== false ? (
                        <input className="lc-inline-title" aria-label={`Rename ${node.title}`} data-testid={`rename-${nodeId}`} defaultValue={node.title} key={`${nodeId}:${node.title}`} onClick={(event) => event.stopPropagation()} onBlur={(event) => { if (event.target.value !== node.title) wf.patchNode(name, nodeId, { title: event.target.value }); }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                      ) : <b>{node.title}</b>}
                      {!!docsByStep.get(nodeId)?.length && (
                        <div className="lc-docs">
                          {docsByStep.get(nodeId)!.map((doc) => (
                            <span
                              key={doc.id}
                              className="lc-doc-chip"
                              data-testid={doc.id.startsWith("doc-") ? doc.id : `doc-${doc.id}`}
                              title={doc.title}
                            >
                              <Icon n="file" />
                              {doc.title}
                            </span>
                          ))}
                        </div>
                      )}
                      {edit && problemsByNode.get(nodeId)?.map((problem) => <span className="lc-node-error" key={problem.id}>{problem.msg}</span>)}
                    </NodeElement>
                    {edit && step && seed && element.primary && (
                      <span className="lc-move" style={{ left: rect.x + rect.width - 46 * fontScale, top: rect.y - 24 * fontScale }}>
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
            </div>
          ))}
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
