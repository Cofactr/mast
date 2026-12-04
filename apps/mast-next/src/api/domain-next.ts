import { toWfFile } from "../workflow/adapter.ts";
import type { GlobalSnapshot } from "./generated/GlobalSnapshot";
import type { ProjectSnapshot } from "./generated/ProjectSnapshot";
import type { Ask } from "./generated/Ask";
import type { Domain, DomainStore, StandIn } from "./domain.ts";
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
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * What the screens still read beyond the model, made from the model alone. A field the model does not have is left empty, never guessed:
 * no chats, no canvas regions, no metrics. The gaps are listed in DOMAIN.md and shrink as the model grows.
 */
export function standInFromCore(core: Core): StandIn {
  const projects = Object.values(core.projects);
  const items: StandIn["items"] = {};
  const decisions: StandIn["decisions"] = [];
  const workflows: StandIn["workflows"] = {};
  for (const p of projects) {
    const dep = new Map(p.dependencies.map((d) => [d.ticketId, d.dependsOnTicketId]));
    items[p.project.id] = p.tickets.map((t) => ({
      id: t.id,
      title: t.title,
      // a ticket with no node is either finished or not started
      at: t.nodeId ?? (t.status === "done" ? "merged" : "queued"),
      ...(dep.has(t.id) ? { dep: dep.get(t.id) } : {}),
    }));
    for (const a of p.asks) decisions.push(askRecord(a));
    const v = p.workflowVersions.find((x) => x.workflowId === p.project.workflowId);
    if (v) workflows[p.project.workflowId] = toWfFile(v.definition as never, (v.layout ?? undefined) as never);
  }
  return {
    spaces: [],
    projectMeta: projects.map((p) => ({
      id: p.project.id,
      name: p.project.name,
      workflowDoc: p.project.workflowId,
      preset: p.project.workflowId,
      idPrefix: p.project.id,
    })),
    items,
    workflows,
    library: { workflows: [], links: {} },
    chats: [],
    decisions,
    runs: {},
    events: projects.flatMap((p) => p.events.map((e) => ({ id: e.id, t: e.timestamp, kind: e.kind as never, text: e.text }))),
    metrics: {},
    canvas: { regions: [], size: { w: 0, h: 0 } },
    evidence: () => null,
  };
}
const askRecord = (a: Ask): StandIn["decisions"][number] => ({
  id: a.id,
  kind: a.kind as never,
  title: a.title,
  detail: a.detail,
  owner: "",
  age: "",
  project: a.projectId,
  ticket: a.ticketId ?? undefined,
  step: a.nodeId ?? undefined,
  options: a.options.map((o) => ({ key: o.key, label: o.label, danger: o.danger, primary: o.primary })),
  res: a.resolution ?? undefined,
});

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
  let stopGlobal: (() => void) | null = null;
  const publish = (next: Core) => {
    core = next;
    domain = domainFromCore(core);
    listeners.forEach((f) => f());
  };
  const watchProject = (id: string) => {
    if (watches.has(id)) return;
    watches.set(
      id,
      api.watchProject(id, (p) => publish({ ...core, projects: { ...core.projects, [id]: p } })),
    );
  };
  const onGlobal = (g: GlobalSnapshot) => {
    publish({ ...core, global: g });
    for (const m of g.map.projects) watchProject(m.project.id);
  };
  return {
    get: () => domain,
    subscribe: (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    actions: {
      resolveDecision: (id, optionKey, by) => {
        const ask = Object.values(core.projects)
          .flatMap((p) => p.asks)
          .find((a) => a.id === id);
        const label = ask?.options.find((o) => o.key === optionKey)?.label ?? optionKey;
        void api.command({ type: "answerAsk", input: { askId: id, resolution: { key: optionKey, label, by }, operationId: newId() } });
      },
      startProject: () => {},
      planProject: () => {},
    },
    async start() {
      const g = await api.getGlobal();
      const projects = Object.fromEntries(
        await Promise.all(g.map.projects.map(async (m) => [m.project.id, await api.getProject(m.project.id)] as const)),
      );
      publish({ global: g, projects });
      stopGlobal = api.watchGlobal(onGlobal);
      for (const id of Object.keys(projects)) watchProject(id);
    },
    stop() {
      stopGlobal?.();
      watches.forEach((s) => s());
      watches.clear();
    },
  } as DomainStore & { start(): Promise<void>; stop(): void };
}
