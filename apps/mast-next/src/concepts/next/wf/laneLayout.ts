import ELK, { type ElkNode, type ELK as ElkEngine } from "elkjs/lib/elk-api";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";

// Share and bound completed and in-flight layouts across graph instances.
const capacity = 24;
const layouts = new Map<string, Promise<ElkNode>>();
let engine: ElkEngine | undefined;
let invocations = 0;

export function laneLayoutCalls() {
  return invocations;
}

export function layoutLanes(graph: ElkNode, revision?: string): Promise<ElkNode> {
  const key = JSON.stringify([graph, revision]);
  const cached = layouts.get(key);
  if (cached) {
    layouts.delete(key);
    layouts.set(key, cached);
    return cached;
  }
  engine ??= new ELK({ workerFactory: () => new ElkWorker() });
  invocations++;
  const layout = engine.layout(graph).catch((error: unknown) => {
    layouts.delete(key);
    throw error;
  });
  layouts.set(key, layout);
  if (layouts.size > capacity) layouts.delete(layouts.keys().next().value!);
  return layout;
}
