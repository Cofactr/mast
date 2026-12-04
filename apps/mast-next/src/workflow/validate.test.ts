import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { type Definition } from "./index.ts";
import { validate } from "./validate.ts";
const root = new URL("../../../../crates/workflow/tests/fixtures/", import.meta.url);
const load = async (name: string): Promise<Definition> => JSON.parse(await readFile(new URL(`${name}.json`, root), "utf8"));
const codes = (d: Definition) => validate(d).map((p) => p.code);
for (const name of ["project", "issues", "coordinator", "review"])
  test(`${name} has no problems`, async () => assert.deepEqual(validate(await load(name)), []));
test("reports unknown kinds, missing outcome arrows and uncapped cycles", async () => {
  const d = await load("project");
  d.nodes.design.kind = "unknown";
  d.nodes.build.outcomes = ["missing"];
  d.edges.push({ from: "pr", on: "again", to: "build" });
  for (const code of ["unknown_kind", "missing_outcome_edge", "uncapped_cycle"]) assert.ok(codes(d).includes(code), code);
});
test("rejects unknown gate types, inputs and duplicate arrows", async () => {
  const d = await load("issues");
  d.nodes.merge.tp = "guess";
  d.nodes.merge.inputs = ["mystery" as never];
  d.edges.push({ ...d.edges[0] });
  for (const code of ["unknown_gate_type", "unknown_input", "duplicate_outcome_edge"]) assert.ok(codes(d).includes(code), code);
});
test("loop exits are reachable, and a loop without a cap is a cycle", async () => {
  const d = await load("issues");
  assert.deepEqual(validate(d), []);
  const cyclic = structuredClone(d);
  cyclic.edges.find((e) => e.from === "ci" && e.on === "failed")!.loop!.onCap = "build";
  assert.ok(codes(cyclic).includes("uncapped_cycle"));
  delete d.edges.find((e) => e.from === "ci" && e.on === "failed")!.loop;
  assert.ok(codes(d).includes("uncapped_cycle"));
  assert.ok(validate(d).some((p) => p.code === "unreachable" && p.node === "escalate"));
});
test("problems are in plain words", async () => {
  const d = await load("issues");
  d.start = "nowhere";
  assert.ok(validate(d).some((p) => p.code === "missing_start" && p.message === "The first step ‘nowhere’ does not exist."));
});
