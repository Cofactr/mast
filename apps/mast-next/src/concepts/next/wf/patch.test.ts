import assert from "node:assert/strict";
import { test } from "node:test";
import { definitionPatch } from "./patch.ts";

test("project patches retain unrelated changes to a later shared version", () => {
  const patch = definitionPatch({ nodes: { plan: { title: "Plan", prompt: "old" }, review: { title: "Review" } }, edges: [] }, { nodes: { plan: { title: "Plan", prompt: "local" }, review: { title: "Review" } }, edges: [] });
  assert.deepEqual(patch, [{ op: "replace", path: "/nodes/plan/prompt", value: "local" }]);
});

test("patch encodes JSON pointer keys and distinguishes null, add and remove", () => {
  assert.deepEqual(definitionPatch({ "a/b~c": 1, removed: true }, { "a/b~c": null, added: false }), [
    { op: "remove", path: "/removed" },
    { op: "replace", path: "/a~1b~0c", value: null },
    { op: "add", path: "/added", value: false },
  ]);
});
