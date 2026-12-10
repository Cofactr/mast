import { toDefinition } from "../../../workflow/adapter.ts";
import type { WfFile } from "../wf/schema.ts";

const summaries = new WeakMap<WfFile, string>();

/** Format stored workflow fields once per immutable workflow revision. */
export function workflowSummary(file: WfFile): string {
  const cached = summaries.get(file);
  if (cached !== undefined) return cached;
  const definition = toDefinition(file);
  const edges = new Map<string, typeof definition.edges>();
  for (const edge of definition.edges) {
    const group = edges.get(edge.from);
    if (group) group.push(edge);
    else edges.set(edge.from, [edge]);
  }
  const lines = [`Source: ${[definition.trigger.kind, definition.trigger.source, definition.trigger.label, definition.trigger.cron].filter(Boolean).join(" · ")}`];
  for (const [id, node] of Object.entries(definition.nodes)) {
    lines.push(`\n${node.title}`);
    if (node.chatKey) lines.push(`Chat: ${node.chatKey}`);
    if (node.stayOpen) lines.push("Chat: Open");
    if (node.when?.text) lines.push(`Condition: ${node.when.text}`);
    if (node.body) lines.push("Per item");
    for (const edge of edges.get(id) ?? []) {
      const loop = edge.loop?.open ? " · Unlimited loop" : edge.loop?.cap !== undefined
        ? ` · Limit: ${edge.loop.cap} → ${edge.loop.onCap ? definition.nodes[edge.loop.onCap]?.title ?? edge.loop.onCap : ""}` : "";
      lines.push(`${edge.on} → ${definition.nodes[edge.to]?.title ?? edge.to}${loop}`);
    }
  }
  for (const signal of definition.signals ?? []) lines.push(`Plan change: ${definition.nodes[signal.from]?.title ?? signal.from} → ${definition.nodes[signal.to]?.title ?? signal.to}`);
  for (const [name, parameter] of Object.entries(definition.parameters ?? {})) lines.push(`${name}: ${parameter.default} · ${parameter.choices.join(", ")}`);
  const summary = lines.join("\n");
  summaries.set(file, summary);
  return summary;
}
