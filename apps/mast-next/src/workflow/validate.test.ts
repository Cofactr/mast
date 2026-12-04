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

// The cases below are the same as in crates/workflow/tests/drift.rs; both compare with tests/fixtures/problems.json, so the Rust and TypeScript validators cannot drift apart silently.
const sortLikeRust = <T extends { code: string; node: string | null; message: string }>(list: T[]) =>
  [...list].sort((a, b) =>
    a.code < b.code
      ? -1
      : a.code > b.code
        ? 1
        : (a.node ?? "") < (b.node ?? "")
          ? -1
          : (a.node ?? "") > (b.node ?? "")
            ? 1
            : a.message < b.message
              ? -1
              : a.message > b.message
                ? 1
                : 0,
  );
test("problems match the fixture written by the Rust validator", async () => {
  const expected = JSON.parse(await readFile(new URL("problems.json", root), "utf8")) as Record<
    string,
    { code: string; node: string | null; message: string }[]
  >;
  const cases: Record<string, Definition> = {};
  for (const name of ["project", "issues", "coordinator", "review"]) cases[name] = await load(name);
  const broken = await load("project");
  broken.nodes.design.kind = "unknown" as never;
  broken.nodes.build.outcomes = ["missing"];
  broken.edges.push({ from: "pr", on: "again", to: "build" });
  cases["project-broken"] = broken;
  const bad = await load("issues");
  bad.nodes.merge.tp = "guess" as never;
  bad.nodes.merge.inputs = ["mystery" as never];
  bad.edges.push({ ...bad.edges[0] });
  cases["issues-bad-values"] = bad;
  const cyclic = await load("issues");
  cyclic.edges.find((e) => e.from === "ci" && e.on === "failed")!.loop!.onCap = "build";
  cases["issues-cyclic-exit"] = cyclic;
  const uncapped = await load("issues");
  delete uncapped.edges.find((e) => e.from === "ci" && e.on === "failed")!.loop;
  cases["issues-uncapped-loop"] = uncapped;
  const noStart = await load("issues");
  noStart.start = "nowhere";
  cases["issues-missing-start"] = noStart;
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(expected).sort());
  for (const [name, d] of Object.entries(cases)) assert.deepEqual(sortLikeRust(validate(d)), expected[name], name);
});
