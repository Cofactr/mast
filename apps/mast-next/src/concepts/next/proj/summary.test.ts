import { test } from "node:test";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { workflowSummary } from "./summary.ts";
import type { WfFile } from "../wf/schema.ts";
import { plannerState } from "./planner.ts";
import type { Domain } from "../../../api/domain.ts";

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

test("planner lookup indexes chats once per snapshot", () => {
  const chats = Array.from({ length: 2000 }, (_, i) => ({ id: `chat-${i}`, state: "idle" })) as Domain["core"]["global"]["chats"];
  const started = performance.now();
  for (let i = 0; i < 2000; i++) assert.equal(plannerState(chats, `chat-${i}`), "idle");
  assert.ok(performance.now() - started < 500, "planner lookups exceed 500 ms");
  assert.equal(plannerState([{ ...chats[0], state: "working" }], "chat-0"), "working");
});
