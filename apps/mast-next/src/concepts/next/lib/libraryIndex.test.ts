import { test } from "node:test";
import { strict as assert } from "node:assert";
import { versionsByWorkflow } from "./libraryIndex.ts";
import type { WorkflowLibrary } from "../../../api/generated/bridge/workflows";

test("workflow library indexes versions once per snapshot", () => {
  let scans = 0;
  const versions = new Proxy([{ id: "v", workflowId: "w" }], { get(target, key, receiver) { if (key === Symbol.iterator) scans++; return Reflect.get(target, key, receiver); } });
  const library = { workflows: [], versions } as unknown as WorkflowLibrary;
  for (let n = 0; n < 1000; n++) assert.equal(versionsByWorkflow(library).get("w")?.length, 1);
  assert.equal(scans, 1);
});
