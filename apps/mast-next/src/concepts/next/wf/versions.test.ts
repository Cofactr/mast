import { test } from "node:test";
import { strict as assert } from "node:assert";
import { applicableOverrides, workflowVersions } from "./versions.ts";

test("labels versions in creation order, with the latest first", () => {
  const library = { workflows: [{ id: "w", name: "Workflow" }], versions: [{ id: "z", workflowId: "w" }, { id: "a", workflowId: "w" }] } as never;
  assert.deepEqual(workflowVersions(library).map(({ version, label }) => [version.id, label]), [["a", "Workflow · v2 (latest)"], ["z", "Workflow · v1"]]);
});

test("retains applicable overrides and reports paths removed from the newer version", () => {
  const operations = [{ op: "replace", path: "/nodes/planning/prompt", value: "Project instructions" }, { op: "replace", path: "/nodes/removed/title", value: "Old change" }];
  const result = applicableOverrides({ nodes: { planning: { prompt: "New instructions" } } }, operations);
  assert.deepEqual(result.retained, [operations[0]]);
  assert.deepEqual(result.dropped, [operations[1]]);
});
