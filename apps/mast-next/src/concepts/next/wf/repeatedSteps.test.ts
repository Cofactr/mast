import assert from "node:assert/strict";
import { test } from "node:test";
import { incomingCounts, repeatedSteps, type WfFile } from "./schema.ts";

test("repeated steps visit branches once and reuse the result while nodes move", () => {
  const nodes: WfFile["nodes"] = { fan: { kind: "fanout", title: "Tickets", body: { entry: "step-0" } }, done: { kind: "end", title: "Done" } };
  const edges: WfFile["edges"] = [{ from: "fan", on: "joined", to: "done" }];
  for (let i = 0; i < 1000; i++) {
    nodes[`step-${i}`] = { kind: "agent", title: `Step ${i}` };
    if (i) edges.push({ from: `step-${i - 1}`, on: "done", to: `step-${i}` });
  }
  edges.push({ from: "step-999", on: "done", to: "step-0" });
  const file: WfFile = { version: 1, name: "budget", title: "Budget", trigger: { kind: "manual" }, start: "fan", nodes, edges };
  const groups = repeatedSteps(file);
  assert.equal(groups[0].members.length, 1000);
  const counts = incomingCounts(file);
  assert.equal(counts.get("step-0"), 1);
  for (let i = 0; i < 1000; i++) {
    assert.strictEqual(repeatedSteps(file), groups);
    assert.strictEqual(incomingCounts(file), counts);
  }
});
