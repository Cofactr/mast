import { test } from "node:test";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { ticketsOf } from "./sim";
import type { Domain } from "../../../api/domain";
import type { WfFile } from "../wf/schema";

const file: WfFile = {
  version: 1, name: "flow", title: "Flow", trigger: { kind: "manual" }, start: "items",
  nodes: { items: { kind: "fanout", title: "Items", body: { entry: "build" } }, build: { kind: "agent", title: "Build", outcomes: ["done"], board: { col: "Build" } }, end: { kind: "end", title: "Done" } },
  edges: [{ from: "build", on: "done", to: "end" }],
};
function fixture(): Domain {
  const tickets = Array.from({ length: 2000 }, (_, i) => ({ id: `t-${i}`, title: `Ticket ${i}`, nodeId: "build", status: "stopped", flags: [] }));
  const snapshot = { tickets, runs: [{ id: "run", ticketId: "t-0", startedAt: "2026-01-01" }], nodeExecutions: [{ id: "exec", runId: "run", nodeId: "build", state: "stopped", visit: 1 }], asks: [] };
  return { source: "next", core: { projects: { p: snapshot } }, standIn: { projectMeta: [{ id: "p", workflowDoc: "flow", preset: "northwind-project" }], workflows: { flow: file }, items: {} } } as unknown as Domain;
}
test("real board shows stored execution states and caches large snapshots", () => {
  const domain = fixture();
  const start = performance.now();
  const first = ticketsOf(domain, "p");
  for (let i = 0; i < 100; i++) assert.equal(ticketsOf(domain, "p"), first);
  assert.ok(performance.now() - start < 500, "board build and cached reads exceed 500 ms");
  assert.deepEqual(first.tickets[0].cells.build, { state: "future", text: "stopped" });
  assert.deepEqual(first.tickets[1].cells.build, { state: "future", text: "—" });
  assert.notEqual(first.tickets[0].group, "merged");
});
