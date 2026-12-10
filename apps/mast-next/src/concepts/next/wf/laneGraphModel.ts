import type { ElkExtendedEdge, ElkNode, ElkPort } from "elkjs/lib/elk-api";
import { modelOf, type Step } from "../proj/model";
import type { ItemSeed } from "../proj/sim";
import type { NodeF, WfFile } from "./schema";

export type LaneElement =
  | { type: "node"; nodeId: string; node: NodeF; seed?: ItemSeed; step?: Step; primary?: boolean; extra?: boolean }
  | { type: "item"; seed: ItemSeed }
  | { type: "orchestrator" }
  | { type: "empty" };
export interface LaneGraphModel {
  graph: ElkNode;
  elements: Record<string, LaneElement>;
  lanes: Record<string, { title?: string; testId: string }>;
  edges: Record<
    string,
    {
      outcome?: string;
      loop?: boolean;
      doc?: boolean;
      spoke?: boolean;
      hidden?: boolean;
      terminal?: boolean;
      reverse?: boolean;
      lane?: string;
      spokeLane?: string;
      docId?: string;
      docFrom?: string;
      docMode?: string;
      part?: string;
      fromNode?: string;
      toNode?: string;
      fromLane?: string;
      toLane?: string;
    }
  >;
}
export type LaneSizes = Record<string, { width: number; height: number }>;

/** Compound lanes have their own downward ELK layout. Cross-lane edges use
 * ports, so ELK routes each segment without flattening the lane hierarchy. */
export function laneGraphModel(
  f: WfFile,
  seeds: ItemSeed[],
  sizes: LaneSizes,
  viewport: number,
  showItems: boolean,
  source?: string,
): LaneGraphModel {
  const model = modelOf(f);
  const elements: LaneGraphModel["elements"] = {};
  const lanes: LaneGraphModel["lanes"] = {};
  const edgeInfo: LaneGraphModel["edges"] = {};
  const rootEdges: ElkExtendedEdge[] = [];
  const children: ElkNode[] = [];
  const owner = new Map<string, ElkNode>();
  const nodeGroups = new Map<string, string[]>();
  let edgeNumber = 0;
  const addNode = (group: ElkNode, id: string, element: LaneElement, sizeKey: string) => {
    elements[id] = element;
    group.children!.push({
      id,
      ...(sizes[sizeKey] ?? { width: 190, height: 42 }),
      ports: [],
      layoutOptions: { "elk.portConstraints": "FIXED_SIDE" },
    });
    owner.set(id, group);
    if (element.type === "node") nodeGroups.set(element.nodeId, [...(nodeGroups.get(element.nodeId) ?? []), id]);
  };
  const lane = (id: string, title: string | undefined, testId: string): ElkNode => {
    lanes[id] = { title, testId };
    const group: ElkNode = {
      id,
      x: children.length * 300,
      y: 0,
      children: [],
      edges: [],
      ports: [],
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.hierarchyHandling": "SEPARATE_CHILDREN",
        "elk.spacing.edgeNode": "16",
        "elk.spacing.edgeEdge": "16",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.alignment": "TOP",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.portConstraints": "FIXED_SIDE",
        "elk.padding": "[top=52,left=22,bottom=22,right=22]",
        "elk.spacing.nodeNode": "20",
        "elk.layered.spacing.nodeNodeBetweenLayers": "28",
        "elk.nodeSize.constraints": "MINIMUM_SIZE",
        "elk.nodeSize.minimum": "(200, 76)",
      },
    };
    if (id === "side-lane") group.layoutOptions!["elk.layered.nodePlacement.strategy"] = "SIMPLE";
    children.push(group);
    return group;
  };
  const planning = model.pre.length ? lane("planning-lane", model.pre[0].node.title, "frame-planning") : undefined;
  model.pre.forEach(
    (step) => planning && addNode(planning, `pre:${step.id}`, { type: "node", nodeId: step.id, node: step.node, step }, `node:${step.id}`),
  );
  const preSide = model.pre.flatMap((step) =>
    f.edges
      .filter(
        (edge) =>
          edge.from === step.id && !edge.loop && f.nodes[edge.to]?.kind === "gate" && !model.pre.some((item) => item.id === edge.to),
      )
      .map((edge) => edge.to),
  );
  const sideIds = [...new Set(preSide)];
  const known = new Set([
    ...model.pre.map((step) => step.id),
    ...model.body.map((step) => step.id),
    ...model.post.map((step) => step.id),
    ...Object.values(model.side),
    ...sideIds,
    ...(model.fan ? [model.fan.id] : []),
  ]);
  const extras = Object.keys(f.nodes).filter((id) => !known.has(id) && f.nodes[id].kind !== "end");
  const side =
    sideIds.length || extras.length
      ? lane("side-lane", model.pre[0] ? `Beside ${model.pre[0].node.title}` : "Beside Planning", "frame-side")
      : undefined;
  for (const id of sideIds) if (side) addNode(side, `side:${id}`, { type: "node", nodeId: id, node: f.nodes[id] }, `node:${id}`);
  for (const id of extras)
    if (side) addNode(side, `side:${id}`, { type: "node", nodeId: id, node: f.nodes[id], extra: true }, `node:${id}`);
  const items = lane("items-lane", model.fan?.node.title, "frame-items");
  if (model.fan) {
    const anchor = "fan-anchor";
    items.children!.push({ id: anchor, width: 1, height: 1 });
    owner.set(anchor, items);
    nodeGroups.set(model.fan.id, [anchor]);
  }
  const ends = [
    ...new Set(
      f.edges.filter((edge) => model.body.some((step) => step.id === edge.from) && f.nodes[edge.to]?.kind === "end").map((edge) => edge.to),
    ),
  ];
  if (showItems && seeds.length === 0) {
    const id = "items-empty";
    elements[id] = { type: "empty" };
    items.children!.push({ id, width: 125, height: 24 });
    owner.set(id, items);
  }
  for (const [index, seed] of seeds.entries()) {
    if (showItems) addNode(items, `item:${index}`, { type: "item", seed }, `item:${index}`);
    for (const step of model.body.filter((step) => !step.node.when || seed.flags?.[step.node.when.flag])) {
      addNode(
        items,
        `item:${index}:${step.id}`,
        { type: "node", nodeId: step.id, node: step.node, step, seed, primary: index === 0 },
        `node:${step.id}`,
      );
      const sideId = model.side[step.id];
      if (sideId && f.nodes[sideId])
        addNode(
          items,
          `item:${index}:${sideId}`,
          { type: "node", nodeId: sideId, node: f.nodes[sideId], seed, primary: index === 0 },
          `node:${sideId}`,
        );
    }
    for (const id of ends)
      addNode(items, `item:${index}:${id}`, { type: "node", nodeId: id, node: f.nodes[id], seed, primary: index === 0 }, `node:${id}`);
  }
  const post = model.post.length ? lane("post-lane", model.post[0].node.title, "frame-post") : undefined;
  model.post.forEach(
    (step) => post && addNode(post, `post:${step.id}`, { type: "node", nodeId: step.id, node: step.node, step }, `node:${step.id}`),
  );
  const segment = (container: ElkNode | undefined, from: string, to: string, info: LaneGraphModel["edges"][string], label?: string) => {
    const id = `edge-${edgeNumber++}`;
    edgeInfo[id] = info;
    const edge: ElkExtendedEdge = {
      id,
      sources: [from],
      targets: [to],
      ...(label ? { labels: [{ text: label, width: sizes[`label:${label}`]?.width ?? label.length * 7, height: 16 }] } : {}),
    };
    (container ? container.edges! : rootEdges).push(edge);
  };
  const connect = (from: string, to: string, info: LaneGraphModel["edges"][string], label?: string) => {
    const a = owner.get(from),
      b = owner.get(to);
    if (!a || !b) return;
    const meta = { ...info, fromNode: from, toNode: to, fromLane: a.id, toLane: b.id };
    if (a === b) return segment(a, from, to, { ...meta, terminal: true, part: "whole" }, label);
    const forward = children.indexOf(a) < children.indexOf(b);
    // Reserve two edge spacings above an intermediate lane for a long connection.
    if (to === "fan-anchor" && children.indexOf(b) - children.indexOf(a) > 1) b.y = 32;
    const suffix = edgeNumber++;
    const fromNode = a.children!.find((node) => node.id === from)!;
    const toNode = b.children!.find((node) => node.id === to)!;
    const fromPort: ElkPort = { id: `node-out-${suffix}`, width: 2, height: 2, layoutOptions: { "elk.port.side": "EAST" } };
    const toPort: ElkPort = { id: `node-in-${suffix}`, width: 2, height: 2, layoutOptions: { "elk.port.side": "WEST" } };
    (fromNode.ports ??= []).push(fromPort);
    (toNode.ports ??= []).push(toPort);
    const aPort: ElkPort = {
      id: `port-out-${suffix}`,
      width: 2,
      height: 2,
      layoutOptions: {
        "elk.port.side":
          to === "fan-anchor" && children.indexOf(b) - children.indexOf(a) > 1 ? "NORTH" : info.loop ? "SOUTH" : forward ? "EAST" : "WEST",
      },
    };
    const bPort: ElkPort = {
      id: `port-in-${suffix}`,
      width: 2,
      height: 2,
      layoutOptions: { "elk.port.side": info.loop ? "SOUTH" : forward ? "WEST" : "EAST" },
    };
    a.ports!.push(aPort);
    b.ports!.push(bPort);
    segment(a, fromPort.id!, aPort.id!, { ...meta, part: "source" }, label);
    segment(undefined, aPort.id!, bPort.id!, { ...meta, part: "bridge" });
    segment(b, bPort.id!, toPort.id!, { ...meta, terminal: true, part: "target" });
  };
  if (elements["items-empty"] && owner.has("fan-anchor")) segment(items, "fan-anchor", "items-empty", { hidden: true });
  // Keep auxiliary steps and documents in a single, stable vertical sequence.
  side?.children?.slice(0, -1).forEach((node, index) => segment(side, node.id, side.children![index + 1].id, { hidden: true }));
  const global = (id: string) => (nodeGroups.get(id) ?? []).find((key) => !key.startsWith("item:"));
  for (const edge of f.edges) {
    const from = global(edge.from),
      to = global(edge.to);
    if (from && to) {
      const label = source && edge.to === model.fan?.id ? `${model.fan.node.title} come from ${source}` : edge.on;
      if (edge.loop && from.startsWith("side:") && to.startsWith("pre:")) connect(from, from, { outcome: edge.on, loop: true }, label);
      else connect(from, to, { outcome: edge.on, loop: !!edge.loop }, label);
    }
    seeds.forEach((seed, index) => {
      const a = `item:${index}:${edge.from}`,
        b = `item:${index}:${edge.to}`;
      if (elements[a] && elements[b]) connect(a, b, { outcome: edge.on, loop: !!edge.loop, lane: seed.id }, edge.on);
    });
  }
  seeds.forEach((seed, index) => {
    const step = model.body.find((item) => !item.node.when || seed.flags?.[item.node.when.flag]);
    if (showItems && step) connect(`item:${index}`, `item:${index}:${step.id}`, { lane: seed.id });
  });
  // Non-rendered ordering edges keep otherwise disconnected compound lanes in columns.
  children.slice(0, -1).forEach((group, index) => segment(undefined, group.id, children[index + 1].id, { hidden: true }));
  const outerEdges: ElkExtendedEdge[] = [{ id: "header-order", sources: ["orchestrator"], targets: ["lanes-wrapper"] }];
  edgeInfo["header-order"] = { hidden: true };
  const header: ElkNode = { id: "orchestrator", width: Math.max(260, viewport - 48), height: 38 };
  elements.orchestrator = { type: "orchestrator" };
  const wrapper: ElkNode = {
    id: "lanes-wrapper",
    children,
    edges: rootEdges,
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.spacing.edgeNode": "16",
      "elk.spacing.edgeEdge": "16",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.portConstraints": "FIXED_SIDE",
      "elk.spacing.nodeNode": "24",
      "elk.layered.spacing.nodeNodeBetweenLayers": "50",
      "elk.layered.nodePlacement.strategy": "INTERACTIVE",
      "elk.padding": "[top=12,left=12,bottom=12,right=12]",
    },
  };
  return {
    graph: {
      id: "root",
      children: [header, wrapper],
      edges: outerEdges,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.hierarchyHandling": "SEPARATE_CHILDREN",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": "20",
        "elk.padding": "[top=12,left=12,bottom=12,right=12]",
      },
    },
    elements,
    lanes,
    edges: edgeInfo,
  };
}
