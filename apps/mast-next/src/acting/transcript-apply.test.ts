import assert from "node:assert/strict";
import test from "node:test";
import { applyFrame } from "./transcript-apply.ts";

const m = (id: string, text = "") => ({
  id,
  role: "assistant",
  parts: [{ id: `${id}p`, kind: "text", text }],
  createdAt: 0,
  deviceId: "d",
});
const base = [m("a", "hi"), m("b")];

test("a reset replaces the transcript", () => {
  assert.deepEqual(
    applyFrame(base, { reset: [m("z")], contextUsage: null }).messages.map((x) => x.id),
    ["z"],
  );
});
test("upsert inserts after its anchor, or at the head for null", () => {
  const d = {
    upsert: [
      { after: "a", entry: m("c") },
      { after: null, entry: m("h") },
    ],
    append: [],
    remove: [],
    count: 4,
    contextUsage: null,
  };
  const r = applyFrame(base, d);
  assert.deepEqual(
    r.messages.map((x) => x.id),
    ["h", "a", "c", "b"],
  );
  assert.equal(r.desynced, false);
});
test("append adds text to one part; a wrong length is a desync", () => {
  const ok = applyFrame(base, {
    upsert: [],
    append: [{ entry: "a", part: "ap", text: " there", len: 8 }],
    remove: [],
    count: 2,
    contextUsage: null,
  });
  assert.equal(ok.messages[0].parts[0].text, "hi there");
  assert.equal(ok.desynced, false);
  const bad = applyFrame(base, {
    upsert: [],
    append: [{ entry: "a", part: "ap", text: " x", len: 99 }],
    remove: [],
    count: 2,
    contextUsage: null,
  });
  assert.equal(bad.desynced, true);
});
test("remove drops entries; a count mismatch is a desync", () => {
  const r = applyFrame(base, { upsert: [], append: [], remove: ["a"], count: 5, contextUsage: null });
  assert.deepEqual(
    r.messages.map((x) => x.id),
    ["b"],
  );
  assert.equal(r.desynced, true);
});
