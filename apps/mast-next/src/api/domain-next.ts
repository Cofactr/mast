import { toWfFile } from "../workflow/adapter.ts";
import type { GlobalSnapshot } from "./generated/GlobalSnapshot";
import type { ProjectSnapshot } from "./generated/ProjectSnapshot";
import type { Ask } from "./generated/Ask";
import type { EvidenceDetails } from "./generated/EvidenceDetails";
import type { Review } from "./generated/Review";
import type { RunPanel } from "./generated/RunPanel";
import type { Domain, DomainStore, EvidenceRecord, StandIn } from "./domain.ts";
import type { NextCommand, NextCommandResult } from "./engine.ts";

/** The bridge's reads and commands for Mast Next's own store. */
export interface NextApi {
  getGlobal(): Promise<GlobalSnapshot>;
  getProject(projectId: string): Promise<ProjectSnapshot>;
  watchGlobal(callback: (snapshot: GlobalSnapshot) => void): () => void;
  watchProject(projectId: string, callback: (snapshot: ProjectSnapshot) => void): () => void;
  command(command: NextCommand): Promise<NextCommandResult>;
}
type Core = Domain["core"];
/** Current run messages and their chats, including a failed node awaiting Retry. */
export function runStatusesOf(snapshot: ProjectSnapshot | undefined) {
  return (snapshot?.runs ?? []).flatMap((run) => {
    if (run.state !== "waiting" || !run.currentNode || !snapshot) return [];
    const execution = snapshot.nodeExecutions
      .filter((entry) => entry.runId === run.id && entry.nodeId === run.currentNode)
      .sort((a, b) => b.visit - a.visit)[0];
    const panel = [...(run.panels ?? [])]
      .reverse()
      .find((entry) => entry.kind === "agent" && entry.nodeId === run.currentNode && entry.summary);
    return panel?.kind === "agent" && panel.summary
      ? [{ id: run.id, title: run.ticketId ?? run.title, text: panel.summary, chatId: execution?.chat?.chatId }]
      : [];
  });
}
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** "3 h", "12 m": how long ago, in the short form the screens use. Empty when the model has no time. */
const ago = (iso: string | null, now: number): string => {
  if (!iso) return "";
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} m` : m < 60 * 48 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
const ASK_KIND = { question: "Question", approval: "Approval", readyToMerge: "Ready to merge", unknown: "Question" } as const;
const VERB: Record<string, string> = { working: "Working", waiting: "Waiting", needs: "Needs you", idle: "Idle", error: "Error" };

/**
 * The records the screens read, made from the model. A field the model does not have is left empty, never guessed: no usage metrics, no
 * library. The model's own records are the source; this only reshapes them.
 */
export function standInFromCore(core: Core, now = Date.now()): StandIn {
  const projects = Object.values(core.projects);
  const items: StandIn["items"] = {};
  const decisions: StandIn["decisions"] = [];
  const planChanges: StandIn["planChanges"] = {};
  const planners: StandIn["planners"] = {};
  const workflows: StandIn["workflows"] = {};
  const runs: StandIn["runs"] = {};
  const evidenceByTicket = new Map<string, EvidenceRecord>();
  for (const p of projects) {
    const dep = new Map(p.dependencies.map((d) => [d.ticketId, d.dependsOnTicketId]));
    items[p.project.id] = p.tickets.map((t) => ({
      id: t.id,
      title: t.title,
      // a finished ticket is merged; one with no node yet is not started
      at: t.status === "done" ? "merged" : (t.nodeId ?? "queued"),
      ...(t.flags?.length ? { flags: Object.fromEntries(t.flags.map((f) => [f, true])) } : {}),
      ...(dep.has(t.id) ? { dep: dep.get(t.id) } : {}),
      ...(t.hold ? { hold: t.hold.reason } : {}),
      ...(t.pullRequest ? { pr: t.pullRequest.number } : {}),
      ...(t.sideGate ? { q: t.sideGate.question, opts: t.sideGate.options.map((o) => ({ key: o.key, label: o.label })) } : {}),
    }));
    planChanges[p.project.id] = p.planChanges ?? [];
    // the planner is the chat session the project keeps under a planner key
    const planner = (p.chatSessions ?? []).find((s) => s.chatKey === "planner");
    if (planner) planners[p.project.id] = { chatId: planner.chatId, chatKey: planner.chatKey, runId: planner.runId };
    // Older review asks have no category. Resolve their node against the run's
    // pinned workflow version so they still open the review screen.
    const runVersions = new Map(p.runs.map((run) => [run.id, run.workflowVersionId]));
    const versions = new Map(p.workflowVersions.map((version) => [version.id, version]));
    for (const a of p.asks) {
      const versionId = a.runId ? runVersions.get(a.runId) : undefined;
      const node = versionId && a.nodeId ? versions.get(versionId)?.definition.nodes[a.nodeId] : undefined;
      const ask = !a.category && node?.kind === "review" ? { ...a, category: "review" } : a;
      decisions.push(askRecord(ask, now, p.reviews.find((r) => r.id === a.id)));
    }
    const v = p.workflowVersions.find((x) => x.id === p.projectWorkflow?.effectiveVersionId);
    if (v) workflows[`project-workflow:${p.project.id}`] = toWfFile(v.definition as never, (v.layout ?? undefined) as never);
    for (const r of p.runs) {
      const ns: Record<string, never> = {};
      for (const e of p.nodeExecutions.filter((x) => x.runId === r.id)) ns[e.nodeId] = e.state as never;
      const version = p.workflowVersions.find((x) => x.id === r.workflowVersionId);
      runs[r.id] = {
        id: r.id,
        wf: `project-workflow:${p.project.id}`,
        title: r.title,
        state: r.state === "completed" ? "done" : r.state,
        ns,
        cur: r.currentNode,
        loops: Object.fromEntries(Object.entries(r.loopCounts).map(([k, v]) => [k, v ?? 0])),
        panels: [...(r.panels ?? []), ...p.nodeExecutions.filter((x) => x.runId === r.id).flatMap((x) => x.panels ?? [])].map(panelRecord),
        started: r.startedAt ?? "",
        elapsed: r.elapsedMs == null ? "" : `${Math.round(r.elapsedMs / 60000)} m`,
      };
    }
    for (const e of p.evidence)
      if (e.ticketId && e.details)
        evidenceByTicket.set(e.ticketId, { ...(evidenceByTicket.get(e.ticketId) ?? { decisionId: "" }), ...evidenceDetails(e.details) });
  }
  const g = core.global;
  const regions = canvasRegions(core);
  return {
    spaces: (g.spaces ?? []).map((x) => ({ id: x.id, name: x.name, rules: [] })),
    projectMeta: projects.map((p) => ({
      id: p.project.id,
      name: p.project.name,
      workflowDoc: `project-workflow:${p.project.id}`,
      preset: p.project.preset ?? p.project.workflowId,
      idPrefix: p.project.ticketPrefix ?? p.project.id,
      // Tickets can exist before any run has started.
      started: p.runs.length > 0,
      planned: p.runs.length > 0 && (p.project.state === "started" || p.project.state === "planned" || p.runs.some((run) => !!run.ticketId)),
    })),
    items,
    workflows,
    library: { workflows: [], links: {} },
    chats: g.chats.map((c) => ({
      id: c.id,
      name: c.name,
      hue: "cobalt",
      perm: "manual",
      state: c.state,
      verb: VERB[c.state] ?? c.state,
      model: c.model ?? "",
      win: 1,
      tools: [],
      used: [],
      subs: [],
      conv: [],
      started: c.startedAt ? ago(c.startedAt, now) : "",
      calls: 0,
      ...(c.waitingOnAskId ? { ask: c.waitingOnAskId } : {}),
    })),
    planChanges,
    planners,
    decisions,
    runs,
    events: [...(g.events ?? []), ...projects.flatMap((p) => p.events ?? [])].map((e) => ({
      id: e.id,
      t: e.timestamp,
      kind: e.kind as never,
      text: e.text,
    })),
    metrics: {},
    canvas: { regions: regions.list, size: regions.size },
    evidence: (id) => {
      const a = decisions.find((x) => x.id === id);
      const rec = a?.ticket ? evidenceByTicket.get(a.ticket) : undefined;
      return rec ? { ...rec, decisionId: id } : null;
    },
  };
}
const askRecord = (a: Ask, now: number, review?: Review): StandIn["decisions"][number] => ({
  id: a.id,
  kind: ASK_KIND[a.kind],
  title: a.title,
  detail: a.detail,
  ...(a.proposedTickets ? { proposedTickets: a.proposedTickets } : {}),
  ...(a.proposalTurnId ? { proposalTurnId: a.proposalTurnId } : {}),
  ...(a.proposalError ? { proposalError: a.proposalError } : {}),
  ...(a.planFeedback ? { planFeedbackPending: true } : {}),
  owner: a.ownerRole ?? a.ownerChatId ?? "",
  age: ago(a.raisedAt ?? null, now),
  project: a.projectId,
  ...(a.ticketId ? { ticket: a.ticketId } : {}),
  ...(a.nodeId ? { step: a.nodeId } : {}),
  ...(a.category ? { cat: a.category } : {}),
  ...(a.round !== null ? { round: a.round } : {}),
  ...(a.inputs?.length ? { inputs: a.inputs } : {}),
  ...(a.batchLabel ? { batch: a.batchLabel } : {}),
  ...(a.destructive ? { destructive: true } : {}),
  ...(review?.comments.length ? { reviewComments: review.comments.map((c) => c.text) } : {}),
  options: a.options.map((o) => ({ key: o.key, label: o.label, danger: o.danger, primary: o.primary })),
  res: a.resolution ?? undefined,
});
const panelRecord = (p: RunPanel): StandIn["runs"][string]["panels"][number] =>
  p.kind === "agent"
    ? {
        k: "agent",
        id: p.id,
        node: p.nodeId,
        title: p.title,
        verbs: p.verbs,
        state: p.state === "done" ? "done" : "working",
        summary: p.summary ?? undefined,
        pips: p.progress ?? undefined,
        hue: "cobalt",
      }
    : p.kind === "gate"
      ? { k: "gate", id: p.id, node: p.nodeId, ask: p.askId, title: p.title, detail: p.detail }
      : p.kind === "review"
        ? {
            k: "review",
            id: p.id,
            node: p.nodeId,
            round: p.round,
            state: p.state as never,
            title: p.title,
            comment: p.comment ?? undefined,
          }
        : p.kind === "metrics"
          ? { k: "metrics", id: p.id, node: p.nodeId, metrics: p.metrics }
          : { k: "note", id: p.id, node: p.nodeId, title: p.title, text: p.text };
const KIND: Record<string, "ctx" | "add" | "del" | "hunk"> = { context: "ctx", addition: "add", deletion: "del", hunk: "hunk" };
const evidenceDetails = (d: EvidenceDetails): Partial<EvidenceRecord> =>
  d.kind === "diff"
    ? {
        diff: d.files.map((f) => ({
          path: f.path,
          add: f.additions,
          del: f.deletions,
          lines: f.lines.map((l) => ({ t: KIND[l.kind], s: l.text, ...(l.note ? { note: l.note } : {}) })),
        })),
      }
    : d.kind === "tests"
      ? { tests: d.rows.map((r) => r.cells as [string, string, string]) }
      : d.kind === "ci"
        ? { ci: d.rows.map((r) => r.cells as [string, string, string]) }
        : d.kind === "sheetRows"
          ? { sheetRows: d.rows.map((r) => r.cells as [string, string, string]) }
          : d.kind === "releaseNotes"
            ? {}
            : d.kind === "findings"
              ? { findings: d.findings.map((f) => ({ id: f.id, file: f.file ?? "", line: f.line ?? 0, text: f.text, real: true })) }
              : { planSteps: d.steps };
/**
 * Where each project sits on the Map: the stored layout, and an automatic grid for projects with no stored position. Nothing is made up
 * about a workflow's position: its first node sits at the corner of its project's region.
 */
function canvasRegions(core: Core): { list: StandIn["canvas"]["regions"]; size: { w: number; h: number } } {
  const layout = core.global.map.layout;
  const stored = layout.regions.map((r) => ({
    id: r.id,
    name: r.name,
    sub: r.subtitle ?? "",
    x: r.x,
    y: r.y,
    w: r.width,
    h: r.height,
    // a project's workflow is drawn as flow-<project>; the layout keys positions by workflow id
    // a project the global snapshot lists before its own snapshot has arrived has a region but no lanes yet
    wfs: core.global.map.projects.flatMap((m) => {
      const pos = layout.workflowPositions[m.project.workflowId];
      return pos?.regionId === r.id && core.projects[m.project.id] ? [{ id: `flow-${m.project.id}`, x: pos.x, y: pos.y }] : [];
    }),
  }));
  const placed = new Set(stored.map((r) => r.id));
  const W = 1100;
  const H = 600;
  const gap = 100;
  const loose = core.global.map.projects.filter((m) => !placed.has(m.project.id));
  const auto = loose.map((m, i) => {
    const pos = layout.projectPositions[m.project.id];
    return {
      id: m.project.id,
      name: m.project.name,
      sub: "",
      x: pos ? pos.x : (i % 2) * (W + gap),
      y: pos ? pos.y : Math.floor(i / 2) * (H + gap),
      w: W,
      h: H,
      wfs: core.projects[m.project.id] ? [{ id: `flow-${m.project.id}`, x: 40, y: 40 }] : [],
    };
  });
  const list = [...stored, ...auto];
  return { list, size: { w: Math.max(0, ...list.map((r) => r.x + (r.w ?? W))), h: Math.max(0, ...list.map((r) => r.y + (r.h ?? H))) } };
}

export function domainFromCore(core: Core, now = Date.now()): Domain {
  return { source: "next", now, core, standIn: standInFromCore(core) };
}

/**
 * The domain served by Mast Next's own store through the bridge: the global snapshot (map and inbox) and one snapshot per project, each
 * kept current by its watch. Nothing here reads Mast.app's data or the Work Outline.
 */
export function createNextDomain(api: NextApi): DomainStore & { start(): Promise<void>; stop(): void } {
  let core: Core = {
    global: {
      revision: 0,
      spaces: [],
      events: [],
      map: { projects: [], layout: { regions: [], projectPositions: {}, workflowPositions: {} } },
      chats: [],
      inbox: { groups: [] },
    },
    projects: {},
  };
  let domain = domainFromCore(core);
  const listeners = new Set<() => void>();
  const watches = new Map<string, () => void>();
  const ops = new Map<string, string>();
  let stopGlobal: (() => void) | null = null;
  const publish = (next: Core) => {
    core = next;
    domain = domainFromCore(core);
    listeners.forEach((f) => f());
  };
  // One event stream for the whole store. A browser keeps only six connections to a host, so a stream per project would leave no room
  // for the writes. A project is read again when the global snapshot says its counts moved.
  const refresh = async (id: string) => {
    const p = await api.getProject(id);
    if (!core.global.map.projects.some((entry) => entry.project.id === id)) return;
    if (p.revision < (core.projects[id]?.revision ?? 0)) return;
    publish({ ...core, projects: { ...core.projects, [id]: p } });
  };
  const onWorkflowChanged = (event: Event) => {
    const projectId = (event as CustomEvent<unknown>).detail;
    if (typeof projectId === "string") void refresh(projectId).catch(() => {});
  };
  const onGlobal = (g: GlobalSnapshot) => {
    const previousRevision = core.global.revision;
    if (g.revision < previousRevision) return;
    const before = new Map(core.global.map.projects.map((m) => [m.project.id, `${m.ticketCount}/${m.openAskCount}/${m.runningCount}/${JSON.stringify(m.project)}`]));
    const proposalVersions = (snapshot: GlobalSnapshot) => new Map(snapshot.inbox.groups.map((group) => [group.projectId, JSON.stringify(group.asks.filter((ask) => ask.proposedTickets).map((ask) => [ask.id, ask.proposalTurnId ?? JSON.stringify(ask.proposedTickets), ask.planFeedback?.id, ask.proposalError]))]));
    const previousProposals = proposalVersions(core.global);
    const nextProposals = proposalVersions(g);
    const ids = new Set(g.map.projects.map((entry) => entry.project.id));
    const projects = Object.fromEntries(Object.entries(core.projects).filter(([id]) => ids.has(id)));
    publish({ global: g, projects });
    for (const m of g.map.projects)
      if ((g.revision > previousRevision && (g.changedProjectId === m.project.id || g.changedProjectId === undefined || g.revision > previousRevision + 1)) || before.get(m.project.id) !== `${m.ticketCount}/${m.openAskCount}/${m.runningCount}/${JSON.stringify(m.project)}` || (previousProposals.get(m.project.id) ?? "[]") !== (nextProposals.get(m.project.id) ?? "[]")) void refresh(m.project.id).catch(() => {});
  };
  return {
    get: () => domain,
    subscribe: (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    actions: {
      requestPlanRevision: async (id, expected, expectedTurn, action, note) => {
        const ask = Object.values(core.projects).flatMap((project) => project.asks).find((entry) => entry.id === id);
        if (!ask) throw new Error("This request is no longer available.");
        const key = `${id}\nrevision\n${JSON.stringify([expected, expectedTurn, action, note])}`;
        const operationId = ops.get(key) ?? newId();
        ops.set(key, operationId);
        await api.command({ type: "requestPlanRevision", input: { askId: id, expected, expectedTurn, action, note, operationId } });
        ops.delete(key);
        await refresh(ask.projectId).catch(() => {});
      },
      approvePlan: async (id, expected, expectedTurn, tickets) => {
        const ask = Object.values(core.projects).flatMap((project) => project.asks).find((entry) => entry.id === id);
        if (!ask) throw new Error("This request is no longer available.");
        const option = ask.options.find((entry) => entry.key === "approved");
        if (!option) throw new Error("Plan approval is unavailable.");
        const key = `${id}\napprovePlan\n${JSON.stringify([expected, expectedTurn, tickets])}`;
        const operationId = ops.get(key) ?? newId();
        ops.set(key, operationId);
        const result = await api.command({ type: "approvePlan", input: { askId: id, expected, expectedTurn, tickets, resolution: { key: option.key, label: option.label, by: "you" }, operationId } });
        if (result.status === "done") { ops.delete(key); await refresh(ask.projectId).catch(() => {}); }
        return result;
      },
      resolveDecision: async (id, optionKey, by) => {
        const ask = Object.values(core.projects)
          .flatMap((p) => p.asks)
          .find((a) => a.id === id);
        if (!ask) throw new Error("This request is no longer available.");
        const label = ask.options.find((o) => o.key === optionKey)?.label ?? optionKey;
        // one operation id per ask and option until it succeeds: a destructive ask asks for the same press twice
        const key = `${id}\n${optionKey}`;
        const operationId = ops.get(key) ?? newId();
        ops.set(key, operationId);
        const r = await api.command({ type: "answerAsk", input: { askId: id, resolution: { key: optionKey, label, by }, operationId } });
        if (r.status === "done") {
          ops.delete(key);
          await refresh(ask.projectId).catch(() => {});
        }
        return { status: r.status };
      },
      startProject: () => {},
      planProject: () => {},
    },
    async start() {
      const g = await api.getGlobal();
      // a project whose snapshot cannot be read yet is left out until the stream says it changed; the others still load
      const loaded = await Promise.all(
        g.map.projects.map(async (m) => [m.project.id, await api.getProject(m.project.id).catch(() => undefined)] as const),
      );
      const projects = Object.fromEntries(loaded.filter((e): e is [string, ProjectSnapshot] => !!e[1]));
      publish({ global: g, projects });
      performance.mark("startup-snapshot-applied");
      stopGlobal = api.watchGlobal(onGlobal);
      if (typeof window !== "undefined") window.addEventListener("mast-next-workflow-changed", onWorkflowChanged);
    },
    stop() {
      stopGlobal?.();
      if (typeof window !== "undefined") window.removeEventListener("mast-next-workflow-changed", onWorkflowChanged);
      watches.forEach((s) => s());
      watches.clear();
    },
  } as DomainStore & { start(): Promise<void>; stop(): void };
}
