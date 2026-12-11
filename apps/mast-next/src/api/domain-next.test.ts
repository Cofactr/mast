import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { createNextDomain, runStatusesOf, type NextApi } from "./domain-next.ts";
import type { ProjectSnapshot } from "./generated/ProjectSnapshot";

/** Real-shaped fixture: 944 tickets and 1,477 asks in the model's own records (crates/next-core/tests/fixtures/real). Names are placeholders. */
const fixture = JSON.parse(
  await readFile(new URL("../../../../crates/next-core/tests/fixtures/real/fixture.json", import.meta.url), "utf8"),
);
const snapshots = (): Record<string, ProjectSnapshot> =>
  Object.fromEntries(
    fixture.projects.map((p: ProjectSnapshot["project"]) => {
      const tickets = fixture.tickets.filter((t: { projectId: string }) => t.projectId === p.id);
      const ids = new Set(tickets.map((t: { id: string }) => t.id));
      const asks = fixture.asks.filter((a: { projectId: string }) => a.projectId === p.id);
      return [
        p.id,
        {
          revision: 1,
          project: p,
          workflows: [],
          workflowVersions: [],
          tickets,
          dependencies: fixture.dependencies.filter((d: { ticketId: string }) => ids.has(d.ticketId)),
          runs: [],
          nodeExecutions: [],
          asks,
          evidence: [],
          reviews: [],
          events: [],
          board: { projectId: p.id, columns: [] },
        },
      ];
    }),
  );
const apiOf = (snaps: Record<string, ProjectSnapshot>): NextApi & { pushed: string[] } => {
  const pushed: string[] = [];
  const watchers = new Map<string, (p: ProjectSnapshot) => void>();
  return {
    pushed,
    getGlobal: async () => ({
      revision: 1,
      spaces: [],
      events: [],
      chats: [],
      map: {
        projects: Object.values(snaps).map((s) => ({
          project: s.project,
          ticketCount: s.tickets.length,
          openAskCount: s.asks.filter((a) => !a.resolution).length,
          runningCount: 0,
        })),
        layout: { regions: [], projectPositions: {}, workflowPositions: {} },
      },
      inbox: { groups: [] },
    }),
    getProject: async (id) => snaps[id],
    watchGlobal: () => () => {},
    watchProject: (id, cb) => {
      watchers.set(id, cb);
      return () => void watchers.delete(id);
    },
    command: async (c) => (pushed.push(JSON.stringify(c)), { status: "done" as const }),
  };
};

test("waiting run status shows the current node reason and opens its latest chat", () => {
  const snapshot = Object.values(snapshots())[0];
  snapshot.runs = [{ id: "run", state: "waiting", currentNode: "build", ticketId: "T-1", title: "Run", panels: [
    { kind: "agent", id: "panel", nodeId: "build", title: "Build", summary: "Waiting to confirm the last turn", verbs: [], state: null, progress: null },
  ] } as ProjectSnapshot["runs"][number]];
  snapshot.nodeExecutions = [
    { id: "old", runId: "run", nodeId: "build", visit: 0, chat: { chatId: "old-chat" } },
    { id: "new", runId: "run", nodeId: "build", visit: 1, chat: { chatId: "ticket-chat" } },
  ] as ProjectSnapshot["nodeExecutions"];
  assert.deepEqual(runStatusesOf(snapshot), [{ id: "run", title: "T-1", text: "Waiting to confirm the last turn", chatId: "ticket-chat" }]);
  snapshot.runs[0].state = "running";
  assert.deepEqual(runStatusesOf(snapshot), []);
});

test("the real-shaped fixture loads into the domain: every ticket, ask and dependency is there", async () => {
  const d = createNextDomain(apiOf(snapshots()));
  await d.start();
  const dom = d.get();
  assert.equal(dom.source, "next");
  assert.equal(Object.values(dom.standIn.items).flat().length, fixture.tickets.length);
  assert.equal(dom.standIn.decisions.length, fixture.asks.length);
  assert.equal(
    Object.values(dom.core.projects).reduce((n, p) => n + p.dependencies.length, 0),
    fixture.dependencies.length,
  );
  assert.equal(dom.core.global.map.projects.length, fixture.projects.length);
  const open = dom.standIn.decisions.filter((a) => !a.res).length;
  assert.equal(open, fixture.asks.filter((a: { resolution: unknown }) => !a.resolution).length);
  d.stop();
});
test("an item with no node is finished or not started, and a dependency becomes the item's dep", async () => {
  const d = createNextDomain(apiOf(snapshots()));
  await d.start();
  const items = Object.values(d.get().standIn.items).flat();
  const done = fixture.tickets.find((t: { nodeId: null; status: string }) => t.nodeId === null && t.status === "done");
  assert.equal(items.find((i) => i.id === done.id)?.at, "merged");
  const dep = fixture.dependencies[0];
  assert.equal(items.find((i) => i.id === dep.ticketId)?.dep, dep.dependsOnTicketId);
});
test("tickets alone do not mark a project as started or planned", async () => {
  const snaps = snapshots();
  const snapshot = Object.values(snaps).find((p) => p.tickets.length > 0)!;
  snapshot.project = { ...snapshot.project, state: "started" };
  snapshot.runs = [];
  const domain = createNextDomain(apiOf(snaps));
  await domain.start();
  const project = domain.get().standIn.projectMeta.find((p) => p.id === snapshot.project.id)!;
  assert.equal(project.started, false);
  assert.equal(project.planned, false);
  domain.stop();
});

test("a ticket run means planning has completed", async () => {
  const snaps = snapshots();
  const snapshot = Object.values(snaps).find((p) => p.tickets.length > 0)!;
  snapshot.project = { ...snapshot.project, state: null };
  snapshot.runs = [{ id: "ticket-run", ticketId: snapshot.tickets[0].id, workflowVersionId: "missing", state: "running", title: "Run", currentNode: null, loopCounts: {}, panels: [], startedAt: null, elapsedMs: null } as ProjectSnapshot["runs"][number]];
  const domain = createNextDomain(apiOf(snaps));
  await domain.start();
  const project = domain.get().standIn.projectMeta.find((p) => p.id === snapshot.project.id)!;
  assert.equal(project.started, true);
  assert.equal(project.planned, true);
  domain.stop();
});

test("answering an ask sends the typed command and nothing else", async () => {
  const api = apiOf(snapshots());
  const d = createNextDomain(api);
  await d.start();
  d.actions.resolveDecision("ask-00001", "yes", "you");
  const sent = api.pushed.map((x) => JSON.parse(x));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "answerAsk");
  assert.equal(sent[0].input.askId, "ask-00001");
  assert.equal(sent[0].input.resolution.key, "yes");
  assert.equal(sent[0].input.resolution.by, "you");
  assert.ok(sent[0].input.operationId);
});
test("proposal updates refresh only their project and unchanged snapshots do not reread", async () => {
  const snaps = snapshots();
  const api = apiOf(snaps);
  const project = Object.values(snaps).find((snapshot) => snapshot.asks.length > 0)!;
  const ask = { ...project.asks[0], proposalTurnId: "turn-1", proposedTickets: [{ key: "a", title: "First", description: "Work", dependsOn: [] }] };
  project.asks = [ask];
  const originalGlobal = await api.getGlobal();
  const global = { ...originalGlobal, inbox: { groups: [{ projectId: project.project.id, asks: [ask] }] } } as typeof originalGlobal;
  api.getGlobal = async () => global;
  const reads: string[] = [];
  api.getProject = async (id) => { reads.push(id); return structuredClone(snaps[id]); };
  let notify!: (snapshot: typeof global) => void;
  api.watchGlobal = (callback) => { notify = callback; return () => {}; };
  const domain = createNextDomain(api);
  await domain.start();
  reads.length = 0;
  const revised = { ...ask, proposalTurnId: "turn-2", proposedTickets: [{ ...ask.proposedTickets[0], title: "Revised" }] };
  project.asks = [revised];
  const next = { ...global, revision: global.revision + 1, changedProjectId: project.project.id, inbox: { groups: [{ projectId: project.project.id, asks: [revised] }] } } as typeof global;
  notify(next);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reads, [project.project.id]);
  assert.equal(domain.get().standIn.decisions.find((entry) => entry.id === ask.id)?.proposedTickets?.[0].title, "Revised");
  reads.length = 0;
  notify(next);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reads, []);
  domain.stop();
});
test("a project change refreshes its snapshot even when map counts stay the same", async () => {
  const snaps = snapshots();
  const api = apiOf(snaps);
  const project = Object.values(snaps).find((entry) => entry.tickets.length > 0)!;
  const global = await api.getGlobal();
  let notify!: (snapshot: typeof global) => void;
  api.watchGlobal = (callback) => { notify = callback; return () => {}; };
  const reads: string[] = [];
  api.getProject = async (id) => { reads.push(id); return structuredClone(snaps[id]); };
  const domain = createNextDomain(api);
  await domain.start();
  reads.length = 0;
  project.tickets[0].title = "Renamed ticket";
  project.revision = global.revision + 1;
  notify({ ...global, revision: global.revision + 1, changedProjectId: project.project.id });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reads, [project.project.id]);
  assert.equal(domain.get().core.projects[project.project.id].tickets[0].title, "Renamed ticket");
  reads.length = 0;
  notify({ ...global, revision: global.revision + 2, changedProjectId: "" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reads, []);
  domain.stop();
});
test("a destructive ask is sent twice with the same operation id; the id is dropped once it succeeds", async () => {
  const snaps = snapshots();
  const api = apiOf(snaps);
  let first = true;
  const sent: string[] = [];
  api.command = async (c) => {
    sent.push((c as { input: { operationId: string } }).input.operationId);
    const status = first ? ("confirmationRequired" as const) : ("done" as const);
    first = false;
    return { status };
  };
  const d = createNextDomain(api);
  await d.start();
  const ask = Object.values(snaps).flatMap((s) => s.asks)[0];
  const key = ask.options[0].key;
  assert.deepEqual(await d.actions.resolveDecision(ask.id, key, "you"), { status: "confirmationRequired" });
  assert.deepEqual(await d.actions.resolveDecision(ask.id, key, "you"), { status: "done" });
  assert.equal(sent[0], sent[1]);
  await d.actions.resolveDecision(ask.id, key, "you");
  assert.notEqual(sent[2], sent[1]);
  await assert.rejects(d.actions.resolveDecision("no-such-ask", "x", "you"), /no longer available/);
});

test("a project the global snapshot lists before its own snapshot loads has a region with no lanes, and nothing throws", async () => {
  const snaps = snapshots();
  const api = apiOf(snaps);
  const first = Object.values(snaps)[0].project;
  const fresh = { ...first, id: "project-new", name: "New project", workflowId: "workflow-new" };
  const getGlobal = api.getGlobal;
  api.getGlobal = async () => {
    const g = await getGlobal();
    return { ...g, map: { ...g.map, projects: [...g.map.projects, { project: fresh, ticketCount: 0, openAskCount: 0, runningCount: 0 }] } };
  };
  api.getProject = async (id) => {
    if (id === "project-new") throw new Error("not yet");
    return snaps[id];
  };
  const d = createNextDomain(api);
  await d.start();
  const dom = d.get();
  const region = dom.standIn.canvas.regions.find((r) => r.id === "project-new");
  assert.ok(region);
  assert.equal(region.wfs.length, 0);
  assert.equal(
    dom.standIn.projectMeta.some((p) => p.id === "project-new"),
    false,
  );
  assert.equal(dom.standIn.canvas.regions.filter((r) => r.wfs.length > 0).length, fixture.projects.length);
  d.stop();
});
test("held tickets, plan changes and the planner chat come from the store's own records", async () => {
  const snaps = snapshots();
  const p = Object.values(snaps).find((s) => s.tickets.length > 1)!;
  const [a, b] = p.tickets;
  p.tickets[0] = { ...a, hold: { reason: "Waiting on the cases API" } };
  p.planChanges = [
    { id: "pc-1", projectId: p.project.id, ticketId: a.id, runId: "run-1", summary: "Cases needs a new API", details: "", state: "filed", plannerResponse: null },
    { id: "pc-2", projectId: p.project.id, ticketId: b.id, runId: "run-1", summary: "Rename the column", details: "", state: "routed", plannerResponse: null },
    { id: "pc-3", projectId: p.project.id, ticketId: b.id, runId: "run-1", summary: "Drop the filter", details: "", state: "resolved", plannerResponse: "Agreed" },
  ];
  p.chatSessions = [{ runId: "run-1", chatKey: "planner", chatId: "chat-planner" }];
  const d = createNextDomain(apiOf(snaps));
  await d.start();
  const dom = d.get();
  assert.equal(dom.standIn.items[p.project.id].find((i) => i.id === a.id)?.hold, "Waiting on the cases API");
  assert.equal(dom.standIn.items[p.project.id].find((i) => i.id === b.id)?.hold, undefined);
  assert.equal(dom.standIn.planChanges[p.project.id].length, 3);
  assert.deepEqual(dom.standIn.planners[p.project.id], { chatId: "chat-planner", chatKey: "planner", runId: "run-1" });
  const { openPlanChanges } = await import("./domain.ts");
  assert.equal(openPlanChanges(dom, p.project.id).length, 2);
  assert.equal(openPlanChanges(dom, p.project.id, b.id).length, 1);
  const other = Object.values(snaps).find((s) => s !== p)!;
  assert.deepEqual(dom.standIn.planChanges[other.project.id], []);
  assert.equal(dom.standIn.planners[other.project.id], undefined);
  d.stop();
});
