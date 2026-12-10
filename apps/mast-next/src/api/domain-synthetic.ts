import { PRESETS } from "../concepts/next/wf/schema";
import { getWf, subscribeWf } from "../concepts/next/wf/store";
import { lib } from "../concepts/next/lib/library";
import { LIBS, SPACE_NAME, SPACE_RULES, usedBy } from "../concepts/next/lib/library";
import { PROJECTS, itemSetsOf } from "./synthetic-projects";
import { REGIONS, WORLD } from "../concepts/canvas/layout";
import {
  CI,
  DOCS_DIFF,
  FINDINGS,
  MERGE_DIFF,
  PLAN_STEPS,
  PR_DIFF,
  RELEASE_NOTES,
  SHEET,
  TESTS,
  evKind,
} from "../concepts/next/evidence/data";
import { applyResolve, store, type World } from "../world";
import { layoutOf, toDefinition } from "../workflow/adapter.ts";
import type {
  Ask,
  Chat,
  Domain,
  DomainStore,
  EvidenceRecord,
  LibraryWorkflow,
  ProjectSnapshot,
  StandIn,
  Ticket,
  TicketStatus,
  WorkflowVersion,
} from "./domain";

/** Evidence for a decision, by what kind of decision it is. Stand-in data only. */
function evidenceOf(w: World, id: string): EvidenceRecord | null {
  const a = w.asks.find((x) => x.id === id);
  if (!a) return null;
  // the walkthrough's evidence is the same sample content for every ask; the screens show the parts the ask's inputs name
  const inputs = a.inputs ?? [];
  return {
    decisionId: id,
    diff: a.cat === "docs" ? DOCS_DIFF : inputs.includes("ci") ? MERGE_DIFF : PR_DIFF,
    tests: TESTS.map((r) => [...r] as [string, string, string]),
    ci: CI.map((r) => [...r] as [string, string, string]),
    sheetRows: SHEET,
    planSteps: [...PLAN_STEPS],
    findings: FINDINGS,
  };
}
const libraryOf = (): StandIn["library"] => {
  const st = lib.get();
  const workflows: LibraryWorkflow[] = LIBS.map((l) => ({
    id: l.id,
    space: l.space,
    name: l.name,
    label: l.label,
    from: l.from,
    latest: st.latest[l.id] ?? l.first,
    first: l.first,
    versions: st.files[l.id] ?? {},
    usedBy: usedBy(l.id, (pid) => PROJECTS[pid]?.name ?? pid),
  }));
  return {
    workflows,
    links: Object.fromEntries(Object.entries(st.links).map(([k, v]) => [k, { workflow: v.wf, version: v.v }])),
  };
};
export function buildDomain(w: World): Domain {
  const wfDocs = getWf().docs;
  const metas = Object.values(PROJECTS).map((p) => ({
    id: p.id,
    name: p.name,
    workflowDoc: p.doc,
    preset: p.preset,
    idPrefix: p.idp,
    // the walkthrough starts with some projects already planned and running
    started: p.id !== "quotes" || !!w.proj?.quotes?.started,
    planned: p.id === "depot" || p.id === "mast" || !!w.proj?.[p.id]?.planned,
  }));
  // a project that has not been planned has no items yet
  const items = Object.fromEntries(
    Object.keys(PROJECTS).map((pid) => [pid, pid === "quotes" && !w.proj?.quotes?.planned ? [] : (itemSetsOf()[pid] ?? [])]),
  );
  const standIn: StandIn = {
    spaces: Object.entries(SPACE_NAME).map(([id, name]) => ({
      id,
      name,
      rules: SPACE_RULES[id as keyof typeof SPACE_RULES].map((text, i) => ({ id: `${id}-${i}`, text })),
    })),
    projectMeta: metas,
    items,
    workflows: Object.fromEntries(Object.entries(wfDocs).map(([name, d]) => [name, d.good])),
    library: libraryOf(),
    chats: w.agents,
    planChanges: {},
    planners: {},
    decisions: w.asks,
    runs: w.runs,
    events: w.events,
    metrics: w.metrics,
    canvas: { regions: REGIONS, size: { w: WORLD.w, h: WORLD.h } },
    evidence: (id) => evidenceOf(w, id),
  };
  return { source: "stand-in", now: Date.now(), core: coreOf(w, standIn), standIn };
}

const chatsOf = (w: World): Chat[] =>
  w.agents.map((a) => ({
    id: a.id,
    projectId: null,
    ticketId: null,
    role: null,
    name: a.name,
    harness: null,
    model: a.model,
    state: a.state,
    startedAt: null,
    waitingOnAskId: a.ask ?? null,
  }));
/** The model's records, made from the stand-in world. Where the world has no value for a model field, it is null or empty, never made up. */
function coreOf(w: World, s: StandIn): Domain["core"] {
  const asksOf = (pid: string): Ask[] =>
    w.asks
      .filter((a) => (a.project ?? "mast") === pid)
      .map((a) => ({
        id: a.id,
        projectId: pid,
        ticketId: a.ticket ?? null,
        runId: null,
        nodeId: a.step ?? null,
        kind: a.kind === "Ready to merge" ? "readyToMerge" : a.kind === "Approval" ? "approval" : "question",
        title: a.title,
        detail: a.detail,
        ownerChatId: null,
        ownerRole: a.owner,
        raisedAt: null,
        category: a.cat ?? null,
        destructive: !!a.destructive,
        round: a.round ?? null,
        inputs: a.inputs ?? [],
        batchLabel: a.batch ?? null,
        options: a.options.map((o) => ({ key: o.key, label: o.label, danger: !!o.danger, primary: !!o.primary })),
        resolution: a.res ? { key: a.res.key, label: a.res.label, by: a.res.by } : null,
      }));
  const projects: Record<string, ProjectSnapshot> = {};
  for (const m of s.projectMeta) {
    const file = s.workflows[m.workflowDoc];
    const versionId = `${m.workflowDoc}@1`;
    const asks = asksOf(m.id);
    const stamp = new Date(Date.UTC(2026, 11, 3, 15)).toISOString();
    const statusOf = (at: string, id: string): TicketStatus =>
      at === "merged" ? "done" : at === "queued" ? "queued" : asks.some((a) => a.ticketId === id && !a.resolution) ? "waiting" : "running";
    const tickets: Ticket[] = (s.items[m.id] ?? []).map((i) => ({
      id: i.id,
      projectId: m.id,
      title: i.title,
      nodeId: i.at,
      group: "Tickets",
      status: statusOf(i.at, i.id),
      createdAt: stamp,
      updatedAt: stamp,
      flags: Object.entries(i.flags ?? {})
        .filter(([, on]) => on)
        .map(([f]) => f),
      pullRequest: i.pr ? { number: i.pr, url: null } : null,
      sideGate: i.q
        ? { question: i.q, options: (i.opts ?? []).map((o) => ({ key: o.key, label: o.label, danger: false, primary: false })) }
        : null,
    }));
    const byNode = new Map<string, Ticket[]>();
    for (const t of tickets) byNode.set(t.nodeId ?? "", [...(byNode.get(t.nodeId ?? "") ?? []), t]);
    projects[m.id] = {
      revision: 1,
      project: {
        id: m.id,
        name: m.name,
        workflowId: m.workflowDoc,
        executionRoot: null,
        preset: m.preset,
        sourceWorkflow: m.workflowDoc,
        ticketPrefix: m.idPrefix,
        state: m.started ? "started" : m.planned ? "planned" : null,
        spaceId: null,
      },
      workflows: [{ id: m.workflowDoc, name: m.workflowDoc }],
      workflowVersions: file
        ? [
            {
              id: versionId,
              workflowId: m.workflowDoc, // the workflow module's hand-written Definition and the generated one differ only in how loosely extra keys are typed
              definition: toDefinition(file) as unknown as WorkflowVersion["definition"],
              layout: layoutOf(file),
            },
          ]
        : [],
      tickets,
      dependencies: (s.items[m.id] ?? []).flatMap((i) => (i.dep ? [{ ticketId: i.id, dependsOnTicketId: i.dep }] : [])),
      runs: Object.values(w.runs).map((r) => ({
        id: r.id,
        projectId: m.id,
        ticketId: null,
        workflowVersionId: versionId,
        title: r.title,
        state: r.state,
        currentNode: r.cur,
        cwd: null,
        parentRunId: null,
        parentExecutionId: null,
        generation: 0,
        loopCounts: r.loops,
        startedAt: null,
        elapsedMs: null,
        panels: [],
      })),
      nodeExecutions: Object.values(w.runs).flatMap((r) =>
        Object.entries(r.ns).map(([nodeId, state]) => ({
          id: `${r.id}:${nodeId}`,
          runId: r.id,
          nodeId,
          state,
          chat: null,
          visit: 1,
          commandId: null,
          outcome: null,
          startedAt: null,
          deadlineMs: null,
          childRunIds: [],
          elapsedMs: null,
          panels: [],
        })),
      ),
      asks,
      evidence: asks.map((a) => ({
        id: `ev-${a.id}`,
        projectId: m.id,
        ticketId: a.ticketId,
        kind: evKind(
          w.asks.find((x) => x.id === a.id),
          a.id,
        ),
        title: a.title,
        content: JSON.stringify(evidenceOf(w, a.id) ?? {}),
        details: null,
      })),
      reviews: w.asks
        .filter((a) => (a.project ?? "mast") === m.id && a.cat === "review")
        .map((a) => ({
          id: a.id,
          projectId: m.id,
          ticketId: a.ticket ?? null,
          state: a.res ? "closed" : "open",
          title: a.title,
          comments: (a.reviewComments ?? []).map((text, i) => ({
            id: `${a.id}-c${i}`,
            author: "reviewer",
            text,
            file: null,
            line: null,
            side: null,
            round: null,
          })),
        })),
      chats: chatsOf(w),
      events: w.events.map((e) => ({ id: e.id, projectId: m.id, kind: e.kind, text: e.text, timestamp: e.t })),
      board: {
        projectId: m.id,
        columns: [...byNode].map(([nodeId, ts]) => ({
          label: nodeId || "Not started",
          nodeId: nodeId || null,
          folded: nodeId === "merged",
          openAskCount: asks.filter((a) => !a.resolution && ts.some((t) => t.id === a.ticketId)).length,
          tickets: ts,
        })),
      },
    };
  }
  const all = Object.values(projects);
  return {
    global: {
      revision: 1,
      spaces: s.spaces.map((x) => ({ id: x.id, name: x.name })),
      events: w.events.map((e) => ({ id: e.id, projectId: null, kind: e.kind, text: e.text, timestamp: e.t })),
      map: {
        projects: all.map((p) => ({
          project: p.project,
          ticketCount: p.tickets.length,
          openAskCount: p.asks.filter((a) => !a.resolution).length,
          runningCount: p.runs.filter((r) => r.state === "running").length,
        })),
        layout: {
          regions: REGIONS.map((r) => ({
            id: r.id,
            name: r.name,
            subtitle: r.sub,
            x: r.x,
            y: r.y,
            width: r.w ?? 1100,
            height: r.h ?? 600,
          })),
          projectPositions: {},
          workflowPositions: Object.fromEntries(REGIONS.flatMap((r) => r.wfs.map((f) => [f.id, { regionId: r.id, x: f.x, y: f.y }]))),
        },
      },
      chats: chatsOf(w),
      inbox: {
        groups: all.map((p) => ({ projectId: p.project.id, asks: p.asks.filter((a) => !a.resolution) })).filter((g) => g.asks.length),
      },
    },
    projects,
  };
}

/** The synthetic world as a domain store, for the walkthrough. Stand-in data only. */
export function createSyntheticDomain(): DomainStore {
  let cache: { w: World; wf: unknown; lib: unknown; d: Domain } | null = null;
  const get = () => {
    const w = store.get();
    const wf = getWf();
    const l = lib.get();
    if (!cache || cache.w !== w || cache.wf !== wf || cache.lib !== l) cache = { w, wf, lib: l, d: buildDomain(w) };
    return cache.d;
  };
  return {
    get,
    subscribe: (f) => {
      const a = store.subscribe(f);
      const b = subscribeWf(f);
      return () => {
        a();
        b();
      };
    },
    actions: {
      approvePlan: async () => { throw new Error("Plan approval is unavailable."); },
      requestPlanRevision: async () => { throw new Error("Plan revision is unavailable."); },
      resolveDecision: async (id, key, by) => {
        store.mutate((w) => applyResolve(w, id, key, by));
        return { status: "done" as const };
      },
      startProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], started: true } };
        }),
      planProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], planned: true } };
        }),
    },
  };
}
void PRESETS;
