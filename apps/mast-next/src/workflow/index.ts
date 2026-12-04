export type NodeKind = 'agent' | 'gate' | 'review' | 'code' | 'fanout' | 'wait' | 'end';
export type GateType = 'approve' | 'choose' | 'ask' | 'review' | 'handoff' | 'answer';
export type Input = 'diff' | 'tests' | 'ci' | 'work' | 'options' | 'row' | 'plan' | 'doc' | 'notes';
export interface Node {
  kind: NodeKind; title: string; outcomes?: string[]; tp?: GateType; body?: { entry: string };
  board?: { col: string; group?: string; done?: string; need?: string; work?: string }; makes?: string;
  inputs?: Input[]; reviewer?: { type: 'human' | 'agent' | 'agent-then-human'; harness?: string; model?: string; skill?: string };
  [key: string]: unknown;
}
export interface Edge { from: string; on: string; to: string; loop?: { cap?: number; onCap?: string; open?: boolean } }
export interface Definition {
  version: 1; name: string; title: string; trigger: { kind: 'linear' | 'github' | 'list' | 'none' | 'schedule' | 'webhook' | 'manual' | 'ticket' | 'queue'; [key: string]: unknown };
  start: string; nodes: Record<string, Node>; edges: Edge[]; [key: string]: unknown;
}
export interface Layout { positions: Record<string, { x: number; y: number }> }
export function reviewPosition(d: Definition, id: string): 'beforePr' | 'afterPr' | 'ambiguous' {
  function states(start: string, stop?: string): [boolean, boolean] {
    const seen = new Set<string>(), stack: [string, boolean][] = [[start, false]];
    let withoutPr = false, withPr = false;
    while (stack.length) {
      const [current, prior] = stack.pop()!, node = d.nodes[current];
      if (!node) { withoutPr = true; continue; }
      const hasPr = prior || node.makes === 'pr', key = `${current}\0${hasPr}`;
      if (seen.has(key)) continue; seen.add(key);
      const children = d.edges.filter(e => e.from === current && !(e.loop?.open || (e.loop?.cap ?? 0) > 0)).map(e => e.to);
      if (node.body) children.push(node.body.entry);
      if (current === stop || (stop === undefined && children.length === 0)) { if (hasPr) withPr = true; else withoutPr = true; }
      else for (const child of children) stack.push([child, hasPr]);
    }
    return [withoutPr, withPr];
  }
  const [beforeWithout, beforeWith] = states(d.start, id);
  if (!beforeWithout && beforeWith) return 'afterPr';
  const [afterWithout, afterWith] = states(id);
  return beforeWithout && !beforeWith && !afterWithout && afterWith ? 'beforePr' : 'ambiguous';
}
export function boardColumns(d: Definition, fanout: string): string[] {
  const seen = new Set<string>(), result: string[] = [];
  function visit(id: string) { if (seen.has(id)) return; seen.add(id); const node = d.nodes[id]; if (!node) return;
    if (node.board) result.push(node.board.col);
    for (const e of d.edges) if (e.from === id && !e.loop) visit(e.to);
  } const entry = d.nodes[fanout]?.body?.entry; if (entry) visit(entry); return result;
}
export function renderProse(d: Definition): string {
  const starts: Record<string, string> = { linear: 'It starts from Linear.', github: 'It starts from GitHub.', list: 'It starts from a list.', none: 'There is no source for items.', schedule: 'It starts on a schedule.', webhook: 'It starts from a webhook.' };
  const lines = [`This workflow is called ‘${d.title.replace(/\.+$/, '')}’.`, starts[d.trigger.kind] ?? 'It starts from a request.'], seen = new Set<string>();
  function visit(id: string) { if (seen.has(id)) return; seen.add(id); const node = d.nodes[id]; if (!node) return;
    lines.push(`The step is ‘${node.title.replace(/\.+$/, '')}’.`);
    const condition = (node.when as { text?: string } | undefined)?.text;
    if (condition !== undefined) lines.push(`This step applies to ${condition.replace(/\.+$/, '')}.`);
    const instruction = node.kind === 'agent' ? node.prompt : node.kind === 'gate' || node.kind === 'review' ? (node.ask as { text?: string } | undefined)?.text : node.note;
    if (typeof instruction === 'string' && instruction) lines.push(instruction);
    if (node.body) { lines.push('The following steps run for each item.'); visit(node.body.entry); lines.push('The per-item steps are listed above.'); }
    for (const e of d.edges) if (e.from === id) {
      lines.push(`After ‘${node.title}’ ends with ‘${e.on}’, go to ‘${d.nodes[e.to]?.title ?? e.to}’.`);
      if (e.loop?.open) lines.push('This loop has no limit.');
      else if (e.loop?.cap !== undefined) lines.push(`After ${e.loop.cap} trips around this loop, go to ‘${e.loop.onCap === undefined ? 'an unspecified step' : d.nodes[e.loop.onCap]?.title ?? e.loop.onCap}’.`);
    }
    for (const e of d.edges) if (e.from === id && !e.loop) visit(e.to);
  } visit(d.start); return lines.join('\n') + '\n';
}
export function managedInstructions(d: Definition): string { return `<!-- BEGIN MAST WORKFLOW -->\n${renderProse(d)}<!-- END MAST WORKFLOW -->\n`; }
export async function requestKey(workflow: string, node: string, item: string): Promise<string> {
  async function part(value: string, role: string): Promise<string> {
    if (/^[A-Za-z0-9_.-]{1,19}$/.test(value)) return value;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${value}\0${role}`));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 19);
  } return `wf:${await part(workflow, 'workflow')}:${await part(node, 'node')}:${await part(item, 'item')}`;
}
export function parseRequestKey(key: string): [string, string, string] | null {
  const match = /^wf:([A-Za-z0-9_.-]{1,19}):([A-Za-z0-9_.-]{1,19}):([A-Za-z0-9_.-]{1,19})$/.exec(key);
  return match ? [match[1], match[2], match[3]] : null;
}
