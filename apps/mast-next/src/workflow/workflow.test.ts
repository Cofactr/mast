import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { renderProse, managedInstructions, boardColumns, reviewPosition, requestKey, parseRequestKey, type Definition } from "./index.ts";
const root = new URL("../../../../crates/workflow/tests/fixtures/", import.meta.url);
for (const name of ["project", "issues", "coordinator", "review"])
  test(`${name} snapshots`, async () => {
    const d: Definition = JSON.parse(await readFile(new URL(`${name}.json`, root), "utf8"));
    assert.equal(renderProse(d), await readFile(new URL(`${name}.prose.txt`, root), "utf8"));
    assert.equal(managedInstructions(d), await readFile(new URL(`${name}.instructions.txt`, root), "utf8"));
    if (name === "project") {
      assert.deepEqual(boardColumns(d, "items"), ["Design", "Build", "Review"]);
      assert.equal(reviewPosition(d, "review"), "afterPr");
    }
    if (name === "issues") assert.equal(reviewPosition(d, "review"), "beforePr");
  });
test("request keys", async () => {
  const key = await requestKey("a".repeat(200), "node:one", "item");
  assert.equal(key, "wf:h5e49e11f8fafe00298:h5e5cc658440f0f7823:item");
  assert.ok(key.length <= 64);
  assert.ok(parseRequestKey(key));
});
test("review position detects a branch that skips PR creation", async () => {
  const d: Definition = JSON.parse(await readFile(new URL("issues.json", root), "utf8"));
  d.nodes.review.outcomes = ["approved", "skip"];
  d.edges.push({ from: "review", on: "skip", to: "item-end" });
  assert.equal(reviewPosition(d, "review"), "ambiguous");
});

test("version 2 preset prose matches the Rust renderer", async () => {
  const d: Definition = JSON.parse(await readFile(new URL("cofactr-project.json", root), "utf8"));
  assert.equal(renderProse(d), await readFile(new URL("cofactr-project.prose.txt", root), "utf8"));
});
