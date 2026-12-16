import { test } from "node:test";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { project, ticketsOf } from "./sim";
import { wfView } from "../../canvas/layout";
import type { Domain } from "../../../api/domain";
import type { WfFile } from "../wf/schema";

const file: WfFile = {
  version: 1, name: "flow", title: "Flow", trigger: { kind: "manual" }, start: "planning",
  nodes: { planning: { kind: "agent", title: "Planning", outcomes: ["done"] }, items: { kind: "fanout", title: "Items", body: { entry: "build" } }, build: { kind: "agent", title: "Build", outcomes: ["done"], board: { col: "Build" } }, end: { kind: "end", title: "Done" } },
  edges: [{ from: "planning", on: "done", to: "items" }, { from: "build", on: "done", to: "end" }],
};
function fixture(): Domain {
  const tickets = Array.from({ length: 2000 }, (_, i) => ({ id: `t-${i}`, title: `Ticket ${i}`, nodeId: "build", status: "stopped", flags: [] }));
  const snapshot = { tickets, runs: [{ id: "run", ticketId: "t-0", startedAt: "2026-01-01" }], nodeExecutions: [{ id: "exec", runId: "run", nodeId: "build", state: "stopped", visit: 1 }], chatSessions: [{ runId: "run", chatKey: "ticket", chatId: "stored-chat" }], asks: [] };
  return { source: "next", core: { projects: { p: snapshot } }, standIn: { projectMeta: [{ id: "p", workflowDoc: "flow", preset: "northwind-project" }], workflows: { flow: file }, items: {}, runs: {}, chats: [], decisions: [] } } as unknown as Domain;
}
test("real board shows stored execution states and caches large snapshots", () => {
  const domain = fixture();
  const start = performance.now();
  const first = ticketsOf(domain, "p");
  for (let i = 0; i < 100; i++) assert.equal(ticketsOf(domain, "p"), first);
  assert.ok(performance.now() - start < 500, "board build and cached reads exceed 500 ms");
  assert.deepEqual(first.tickets[0].cells.build, { state: "waiting", text: "Stopped" });
  assert.deepEqual(first.tickets[1].cells.build, { state: "future", text: "—" });
  assert.notEqual(first.tickets[0].group, "merged");
  assert.equal(first.tickets[0].chatId, "stored-chat");
  assert.equal(first.tickets[1].chatId, undefined);
});

test("a real project without an active run does not invent map activity", () => {
  const view = wfView("flow-p", fixture());
  assert.equal(view.live, false);
  assert.equal(view.cur, null);
  assert.equal(view.runTitle, "");
});

test("the planning stage reflects stored executions and is cached", () => {
  const domain = fixture();
  assert.deepEqual(project(domain, "p").stages[0], { id: "plan", name: "Planning", state: "future", count: "Not started" });
  const snapshot = domain.core.projects.p;
  const updated = { ...snapshot, runs: [...snapshot.runs, { id: "parent", ticketId: null, startedAt: "2026-02-01" }], nodeExecutions: [...snapshot.nodeExecutions, { id: "plan", runId: "parent", nodeId: "planning", state: "waiting", visit: 1 }] } as typeof snapshot;
  const next = { ...domain, core: { ...domain.core, projects: { ...domain.core.projects, p: updated } } };
  const started = performance.now();
  const stages = project(next, "p").stages;
  for (let i = 0; i < 100; i++) assert.equal(project(next, "p").stages, stages);
  assert.ok(performance.now() - started < 500, "stage lookups exceed 500 ms");
  assert.deepEqual(stages[0], { id: "plan", name: "Planning", state: "active", count: "Waiting" });
});

test("the board shows a skipped ticket and its prerequisite reason", () => {
  const domain = fixture();
  const snapshot = domain.core.projects.p;
  const updated = { ...snapshot, tickets: [{ ...snapshot.tickets[0], status: "skipped", skipReason: "Foundation failed" }] } as typeof snapshot;
  const next = { ...domain, core: { ...domain.core, projects: { ...domain.core.projects, p: updated } } };
  assert.equal(ticketsOf(next, "p").tickets[0].cells.build.text, "Skipped · Foundation failed");
});
