import { test } from "node:test";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { workflowSummary } from "./summary.ts";
import type { WfFile } from "../wf/schema.ts";

test("workflow summary stays bounded and follows revisions", () => {
  const nodes: WfFile["nodes"] = {};
  const edges: WfFile["edges"] = [];
  for (let i = 0; i < 2000; i++) {
    nodes[`step-${i}`] = { kind: "agent", title: `Step ${i}` };
    if (i) edges.push({ from: `step-${i - 1}`, on: "done", to: `step-${i}` });
  }
  const file: WfFile = { version: 1, name: "test", title: "Test", trigger: { kind: "manual" }, start: "step-0", nodes, edges };
  const started = performance.now();
  const first = workflowSummary(file);
  for (let i = 0; i < 100; i++) assert.equal(workflowSummary(file), first);
  assert.ok(performance.now() - started < 500, "summary calculation and cached reads exceed 500 ms");
  assert.match(first, /done → Step 1999/);
  const revised = { ...file, nodes: { ...nodes, "step-0": { ...nodes["step-0"], title: "Renamed" } } };
  assert.match(workflowSummary(revised), /Renamed/);
});
