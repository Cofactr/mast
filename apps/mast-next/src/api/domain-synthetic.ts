import { PRESETS } from "../concepts/next/wf/schema";
import { getWf, subscribeWf } from "../concepts/next/wf/store";
import { lib } from "../concepts/next/lib/library";
import { LIBS, SPACE_NAME, SPACE_RULES, usedBy } from "../concepts/next/lib/library";
import { PROJECTS, itemSetsOf } from "../concepts/next/proj/sim";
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
import type { Ask, Domain, DomainStore, EvidenceRecord, LibraryWorkflow, ProjectSnapshot, StandIn, Ticket, TicketStatus } from "./domain";

/** Evidence for a decision, by what kind of decision it is. Stand-in data only. */
function evidenceOf(w: World, id: string): EvidenceRecord | null {
  const a = w.asks.find((x) => x.id === id);
  if (!a) return null;
  const k = evKind(a, id);
  const rec: EvidenceRecord = { decisionId: id };
  if (k === "pr" || k === "review") Object.assign(rec, { diff: PR_DIFF, tests: [...TESTS], ci: [...CI] });
  if (k === "merge") Object.assign(rec, { diff: MERGE_DIFF, tests: [...TESTS], ci: [...CI] });
  if (k === "docs") rec.diff = DOCS_DIFF;
  if (k === "row" || k === "hd") rec.sheetRows = SHEET;
  if (k === "plan") rec.planSteps = [...PLAN_STEPS];
  if (k === "theirpr") rec.findings = FINDINGS;
  const notes = RELEASE_NOTES[w.release.title];
  if (notes && (id === "rel" || a.kind === "Ready to merge")) rec.releaseNotes = notes;
  return rec;
}
const libraryOf = (): StandIn["library"] => {
  const st = lib.get();
  const workflows: LibraryWorkflow[] = LIBS.map((l) => ({
    id: l.id,
    space: l.space,
    name: l.name,
    label: l.label,
    from: l.from,
    skills: l.skills,
    latest: st.latest[l.id] ?? l.first,
    first: l.first,
    versions: st.files[l.id] ?? {},
    usedBy: usedBy(l.id),
  }));
  return {
    workflows,
    triggers: st.triggers.map((t) => ({ id: t.id, workflow: t.wf, text: t.text, on: t.on, title: t.title })),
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
    started: w.proj?.[p.id]?.started,
    planned: w.proj?.[p.id]?.planned,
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
    decisions: w.asks,
    runs: w.runs,
    events: w.events,
    metrics: w.metrics,
    release: w.release,
    banner: w.banner,
    approvalRules: w.rules ?? [],
    canvas: { regions: REGIONS, size: { w: WORLD.w, h: WORLD.h } },
    evidence: (id) => evidenceOf(w, id),
  };
  return { source: "stand-in", now: Date.now(), core: coreOf(w, standIn), standIn };
}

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
        kind: a.kind,
        title: a.title,
        detail: a.detail,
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
    }));
    const byNode = new Map<string, Ticket[]>();
    for (const t of tickets) byNode.set(t.nodeId ?? "", [...(byNode.get(t.nodeId ?? "") ?? []), t]);
    projects[m.id] = {
      revision: 1,
      project: { id: m.id, name: m.name, workflowId: m.workflowDoc },
      workflows: [{ id: m.workflowDoc, name: m.workflowDoc }],
      workflowVersions: file ? [{ id: versionId, workflowId: m.workflowDoc, definition: toDefinition(file), layout: layoutOf(file) }] : [],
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
      })),
      nodeExecutions: Object.values(w.runs).flatMap((r) =>
        Object.entries(r.ns).map(([nodeId, state]) => ({ id: `${r.id}:${nodeId}`, runId: r.id, nodeId, state, chat: null })),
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
      })),
      reviews: w.asks
        .filter((a) => (a.project ?? "mast") === m.id && a.cat === "review")
        .map((a) => ({
          id: a.id,
          projectId: m.id,
          ticketId: a.ticket ?? null,
          state: a.res ? "closed" : "open",
          title: a.title,
          comments: (a.reviewComments ?? []).map((text, i) => ({ id: `${a.id}-c${i}`, author: "reviewer", text })),
        })),
      events: w.events.map((e) => ({ id: e.id, projectId: m.id, kind: e.kind, text: e.text, timestamp: e.t })),
      board: { projectId: m.id, columns: [...byNode].map(([label, ts]) => ({ label: label || "Not started", tickets: ts })) },
    };
  }
  const all = Object.values(projects);
  return {
    global: {
      revision: 1,
      map: {
        projects: all.map((p) => ({
          project: p.project,
          ticketCount: p.tickets.length,
          openAskCount: p.asks.filter((a) => !a.resolution).length,
          runningCount: p.runs.filter((r) => r.state === "running").length,
        })),
      },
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
      resolveDecision: (id, key, by) => store.mutate((w) => applyResolve(w, id, key, by)),
      startProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], started: true } };
        }),
      planProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], planned: true } };
        }),
      queueRestart: () =>
        store.mutate((w) => {
          w.release.restart = "pending";
        }),
      addRule: (text) =>
        store.mutate((w) => {
          w.rules = [...(w.rules ?? []), { id: `r-${(w.rules?.length ?? 0) + 1}`, text }];
        }),
    },
  };
}
void PRESETS;
