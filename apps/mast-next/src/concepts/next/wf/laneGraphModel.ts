import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { modelOf, type Step } from "../proj/model";
import type { ItemSeed } from "../proj/sim";
import type { NodeF, WfFile } from "./schema";

export type LaneElement =
  | { type: "node"; nodeId: string; node: NodeF; seed?: ItemSeed; step?: Step; primary?: boolean }
  | { type: "doc"; doc: NonNullable<WfFile["docs"]>[number] }
  | { type: "item"; seed: ItemSeed }
  | { type: "orchestrator" };
export interface LaneGraphModel {
  graph: ElkNode;
  elements: Record<string, LaneElement>;
  lanes: Record<string, { title?: string; testId: string }>;
  edges: Record<string, { outcome?: string; loop?: boolean; doc?: boolean; spoke?: boolean }>;
}
export type LaneSizes = Record<string, { width: number; height: number }>;

/** Build ELK's compound graph from definition and the visible item lanes. */
export function laneGraphModel(f: WfFile, seeds: ItemSeed[], sizes: LaneSizes, viewport: number): LaneGraphModel {
  const model = modelOf(f);
  const elements: LaneGraphModel["elements"] = {};
  const lanes: LaneGraphModel["lanes"] = {};
  const edgeInfo: LaneGraphModel["edges"] = {};
  const edges: ElkExtendedEdge[] = [];
  const children: ElkNode[] = [];
  const nodeGroups = new Map<string, string[]>();
  let edgeNumber = 0;
  const addNode = (group: ElkNode, id: string, element: LaneElement, sizeKey: string) => {
    elements[id] = element;
    const measured = sizes[sizeKey] ?? { width: 190, height: 42 };
    group.children!.push({ id, ...measured });
    if (element.type === "node") nodeGroups.set(element.nodeId, [...(nodeGroups.get(element.nodeId) ?? []), id]);
  };
  const addEdge = (from: string, to: string, info: LaneGraphModel["edges"][string], label?: string) => {
    const id = `edge-${edgeNumber++}`;
    edgeInfo[id] = info;
    edges.push({
      id,
      sources: [from],
      targets: [to],
      ...(label ? { labels: [{ text: label, width: sizes[`label:${label}`]?.width ?? label.length * 7, height: 16 }] } : {}),
    });
  };
  const lane = (id: string, title: string | undefined, testId: string): ElkNode => {
    lanes[id] = { title, testId };
    const group: ElkNode = { id, children: [], layoutOptions: { "elk.padding": "[top=42,left=22,bottom=22,right=22]" } };
    children.push(group);
    return group;
  };
  const band: ElkNode = { id: "orchestrator", width: Math.max(250, viewport - 48), height: 38 };
  children.push(band);
  elements.orchestrator = { type: "orchestrator" };
  const planning = model.pre.length ? lane("planning-lane", model.pre[0].node.title, "frame-planning") : undefined;
  model.pre.forEach(
    (s) => planning && addNode(planning, `pre:${s.id}`, { type: "node", nodeId: s.id, node: s.node, step: s }, `node:${s.id}`),
  );
  const preSide = model.pre.flatMap((step) =>
    f.edges
      .filter(
        (edge) => edge.from === step.id && !edge.loop && f.nodes[edge.to]?.kind === "gate" && !model.pre.some((p) => p.id === edge.to),
      )
      .map((edge) => edge.to),
  );
  const sideIds = [...new Set(preSide)];
  const side = sideIds.length || f.docs?.length ? lane("side-lane", undefined, "frame-side") : undefined;
  for (const id of sideIds) if (side) addNode(side, `side:${id}`, { type: "node", nodeId: id, node: f.nodes[id] }, `node:${id}`);
  for (const doc of f.docs ?? []) if (side) addNode(side, `doc:${doc.id}`, { type: "doc", doc }, `doc:${doc.id}`);
  const itemGroup = lane("items-lane", model.fan?.node.title, "frame-items");
  if (model.fan) nodeGroups.set(model.fan.id, ["items-lane"]);
  // A fan-out with no active tickets is an empty lane, not a simulated ticket.
  for (const [index, seed] of seeds.entries()) {
    const group: ElkNode = { id: `item-lane:${index}`, children: [], layoutOptions: { "elk.padding": "[top=8,left=8,bottom=8,right=8]" } };
    itemGroup.children!.push(group);
    addNode(group, `item:${index}`, { type: "item", seed }, `item:${index}`);
    const steps = model.body.filter((step) => !step.node.when || seed.flags?.[step.node.when.flag]);
    for (const step of steps) {
      addNode(
        group,
        `item:${index}:${step.id}`,
        { type: "node", nodeId: step.id, node: step.node, step, seed, primary: index === 0 },
        `node:${step.id}`,
      );
      const sideId = model.side[step.id];
      if (sideId && f.nodes[sideId])
        addNode(
          group,
          `item:${index}:${sideId}`,
          { type: "node", nodeId: sideId, node: f.nodes[sideId], seed, primary: index === 0 },
          `node:${sideId}`,
        );
    }
    if (steps.length) addEdge(`item:${index}`, `item:${index}:${steps[0].id}`, {});
  }
  const post = model.post.length ? lane("post-lane", model.post[0].node.title, "frame-post") : undefined;
  model.post.forEach(
    (step) => post && addNode(post, `post:${step.id}`, { type: "node", nodeId: step.id, node: step.node, step }, `node:${step.id}`),
  );
  const getGlobal = (id: string) => (nodeGroups.get(id) ?? []).find((key) => !key.startsWith("item:"));
  for (const edge of f.edges) {
    const fromGlobal = getGlobal(edge.from);
    const toGlobal = getGlobal(edge.to);
    if (fromGlobal && toGlobal) addEdge(fromGlobal, toGlobal, { outcome: edge.on, loop: !!edge.loop }, edge.on);
    seeds.forEach((_, index) => {
      const from = `item:${index}:${edge.from}`;
      const to = `item:${index}:${edge.to}`;
      if (elements[from] && elements[to]) addEdge(from, to, { outcome: edge.on, loop: !!edge.loop }, edge.on);
    });
  }
  for (const doc of f.docs ?? []) {
    const from = getGlobal(doc.step);
    if (from && elements[`doc:${doc.id}`]) addEdge(from, `doc:${doc.id}`, { doc: true });
  }
  if (model.pre[0]) addEdge("orchestrator", `pre:${model.pre[0].id}`, { spoke: true });
  if (model.fan && seeds.length) addEdge("orchestrator", "item:0", { spoke: true });
  return {
    graph: {
      id: "root",
      children,
      edges,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.hierarchyHandling": "INCLUDE_CHILDREN",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": "30",
        "elk.layered.spacing.nodeNodeBetweenLayers": "36",
        "elk.layered.spacing.edgeNodeBetweenLayers": "20",
        "elk.edgeLabels.inline": "false",
        "elk.json.edgeCoords": "ROOT",
        "elk.json.shapeCoords": "PARENT",
      },
    },
    elements,
    lanes,
    edges: edgeInfo,
  };
}
