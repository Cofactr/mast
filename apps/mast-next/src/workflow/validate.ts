import { reviewPosition, type Definition, type Node } from "./index.ts";

/** A problem in a definition: a stable code, the step it concerns, and a sentence for people. Mirrors `Problem` in crates/workflow. */
export interface Problem {
  code: string;
  node: string | null;
  message: string;
}
const problem = (code: string, node: string | null, message: string): Problem => ({ code, node, message });

const KINDS = ["agent", "gate", "review", "code", "fanout", "wait", "end"];
const GATES = ["approve", "choose", "ask", "review", "handoff", "answer"];
const INPUTS = ["diff", "tests", "ci", "work", "options", "row", "plan", "doc", "notes"];
const TRIGGERS = ["linear", "github", "list", "none", "schedule", "webhook", "manual", "ticket", "queue"];
const REVIEWERS = ["human", "agent", "agent-then-human"];
const DEFAULT_OUTCOMES: Record<string, string[]> = {
  agent: ["done"],
  gate: ["approved", "rejected"],
  review: ["approved", "changes_requested"],
  code: ["done", "abandoned"],
  fanout: ["joined", "partial"],
  wait: ["fired", "timeout"],
};
const outcomes = (n: Node): string[] => n.outcomes ?? DEFAULT_OUTCOMES[n.kind] ?? [];
const capped = (e: Definition["edges"][number]) => e.loop?.open === true || (e.loop?.cap ?? 0) > 0;
function next(d: Definition, id: string, includeLoops: boolean): string[] {
  const out: string[] = [];
  for (const e of d.edges.filter((x) => x.from === id)) {
    if (includeLoops || !capped(e)) out.push(e.to);
    if (e.loop?.onCap !== undefined) out.push(e.loop.onCap);
  }
  const body = d.nodes[id]?.body;
  if (body) out.push(body.entry);
  return out;
}
function reachable(d: Definition, start: string, includeLoops: boolean): Set<string> {
  const seen = new Set<string>(),
    stack = [start];
  for (let id = stack.pop(); id !== undefined; id = stack.pop())
    if (id in d.nodes && !seen.has(id)) {
      seen.add(id);
      stack.push(...next(d, id, includeLoops));
    }
  return seen;
}
/** The same checks, codes and wording as `validate` in crates/workflow, so the Problems panel matches what Mast would say. */
export function validate(d: Definition): Problem[] {
  const out: Problem[] = [];
  if (d.version !== 1 && d.version !== 2) out.push(problem("version", null, "The workflow version must be 1 or 2."));
  if (!TRIGGERS.includes(d.trigger.kind))
    out.push(problem("unknown_trigger_kind", null, `The trigger kind ‘${d.trigger.kind}’ is unknown.`));
  if ("canvas" in d || "layout" in d) out.push(problem("layout_in_definition", null, "Keep the drawing in a separate layout file."));
  if (!(d.start in d.nodes)) out.push(problem("missing_start", null, `The first step ‘${d.start}’ does not exist.`));
  const reached = reachable(d, d.start, true);
  for (const [id, node] of Object.entries(d.nodes)) {
    if (!reached.has(id)) out.push(problem("unreachable", id, `‘${node.title}’ cannot be reached from the first step.`));
    if (!KINDS.includes(node.kind)) out.push(problem("unknown_kind", id, `‘${node.title}’ has an unknown step kind ‘${node.kind}’.`));
    if (node.kind === "gate" && !node.tp) out.push(problem("missing_gate_type", id, `‘${node.title}’ needs a gate type.`));
    if (node.tp && !GATES.includes(node.tp))
      out.push(problem("unknown_gate_type", id, `‘${node.title}’ has an unknown gate type ‘${node.tp}’.`));
    if (node.kind === "review" && !(node.reviewer && REVIEWERS.includes(node.reviewer.type)))
      out.push(problem("invalid_reviewer", id, `‘${node.title}’ needs a human, agent, or agent-then-human reviewer.`));
    for (const input of node.inputs ?? [])
      if (!INPUTS.includes(input)) out.push(problem("unknown_input", id, `‘${node.title}’ has an unknown input ‘${input}’.`));
    if (
      (node.kind === "review" || (node.kind === "gate" && node.tp === "review")) &&
      Object.values(d.nodes).some((n) => n.makes === "pr") &&
      reviewPosition(d, id) === "ambiguous"
    )
      out.push(problem("ambiguous_review_position", id, `The position of ‘${node.title}’ relative to a pull request is unclear.`));
    for (const outcome of outcomes(node)) {
      const count = d.edges.filter((e) => e.from === id && e.on === outcome).length;
      if (count === 0) out.push(problem("missing_outcome_edge", id, `‘${node.title}’ has nowhere to go after ‘${outcome}’.`));
      if (count > 1) out.push(problem("duplicate_outcome_edge", id, `‘${node.title}’ has more than one arrow for ‘${outcome}’.`));
    }
    if (node.body && !(node.body.entry in d.nodes))
      out.push(problem("missing_body_entry", id, `The body of ‘${node.title}’ starts at a missing step.`));
  }
  for (const e of d.edges) {
    if (!(e.from in d.nodes) || !(e.to in d.nodes))
      out.push(problem("missing_edge_node", e.from, `An arrow from ‘${e.from}’ refers to a missing step.`));
    const from = d.nodes[e.from];
    if (from && !outcomes(from).includes(e.on))
      out.push(problem("unknown_outcome", e.from, `‘${from.title}’ has no outcome named ‘${e.on}’.`));
    if (e.loop) {
      if (e.loop.open === true && (e.loop.cap !== undefined || e.loop.onCap !== undefined))
        out.push(problem("invalid_loop", e.from, "An open loop cannot also have a cap or a cap exit."));
      if (e.loop.open !== true && (!e.loop.cap || e.loop.onCap === undefined || !(e.loop.onCap in d.nodes)))
        out.push(
          problem("invalid_loop", e.from, "A loop needs a positive cap and a step to visit when it is reached, or it must be open."),
        );
    }
  }
  const done = new Set<string>();
  function cycle(id: string, active: Set<string>) {
    if (done.has(id)) return;
    if (active.has(id)) {
      out.push(problem("uncapped_cycle", id, `The loop through ‘${id}’ needs a cap or must be marked open.`));
      return;
    }
    active.add(id);
    for (const n of next(d, id, false)) if (n in d.nodes) cycle(n, active);
    active.delete(id);
    done.add(id);
  }
  for (const id of Object.keys(d.nodes)) cycle(id, new Set());
  return out;
}
