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
function reachable(d: Definition, start: string): Set<string> {
  const seen = new Set<string>(), stack = [start];
  while (stack.length) { const id = stack.pop()!; if (!d.nodes[id] || seen.has(id)) continue; seen.add(id);
    for (const e of d.edges) if (e.from === id && !(e.loop?.open || (e.loop?.cap ?? 0) > 0)) stack.push(e.to);
    if (d.nodes[id].body) stack.push(d.nodes[id].body!.entry);
  } return seen;
}
export function reviewPosition(d: Definition, id: string): 'beforePr' | 'afterPr' | 'ambiguous' {
  let before = false, after = false;
  for (const [pr, node] of Object.entries(d.nodes)) if (node.makes === 'pr') { before ||= reachable(d, id).has(pr); after ||= reachable(d, pr).has(id); }
  return before && !after ? 'beforePr' : after && !before ? 'afterPr' : 'ambiguous';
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
    lines.push(`The next step is ‘${node.title.replace(/\.+$/, '')}’.`);
    const condition = (node.when as { text?: string } | undefined)?.text;
    if (condition !== undefined) lines.push(`This step applies to ${condition.replace(/\.+$/, '')}.`);
    const instruction = node.kind === 'agent' ? node.prompt : node.kind === 'gate' || node.kind === 'review' ? (node.ask as { text?: string } | undefined)?.text : node.note;
    if (typeof instruction === 'string' && instruction) lines.push(instruction);
    if (node.body) { lines.push('The following steps run for each item.'); visit(node.body.entry); }
    for (const e of d.edges) if (e.from === id && e.loop) lines.push(`After ‘${e.on}’, return to ‘${d.nodes[e.to]?.title ?? e.to}’.`);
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
