import { test } from "node:test";
import { strict as assert } from "node:assert";
import { applyContent, applyFiles, applyHistory, applySymbols, CAPS, idle } from "./searchState.ts";

test("files keep at most the cap and say when there were more", () => {
  const frame = Array.from({ length: CAPS.files + 5 }, (_, i) => ({ path: `f${i}`, name: `f${i}`, kind: "file" as const, score: 1 }));
  const s = applyFiles(frame)!;
  assert.equal(s.items.length, CAPS.files);
  assert.equal(s.truncated, true);
  assert.equal(applyFiles({ error: "no" })!.message, "no");
});
test("symbols and history read their own frames and ignore the others", () => {
  assert.equal(applySymbols({ matches: [], truncated: true })!.truncated, true);
  assert.equal(applySymbols([] as never), null);
  const page = { commits: [], branchTips: [], headSha: null, nextCursor: 9, totalCount: null, headCommitCount: null };
  assert.equal(applyHistory(page)!.truncated, true);
});
test("content streams: progress, matches up to the cap, then complete", () => {
  let s = { ...idle<never>(), status: "searching" as const } as ReturnType<typeof idle<never>>;
  let c = s as unknown as Parameters<typeof applyContent>[0];
  c = applyContent(c, { type: "progress", files: 3 });
  assert.equal(c.files, 3);
  for (let i = 0; i < CAPS.content + 3; i++) c = applyContent(c, { type: "match", path: "a", line: i, preview: "x", ranges: [] });
  assert.equal(c.items.length, CAPS.content);
  assert.equal(c.truncated, true);
  c = applyContent(c, { type: "complete", matches: 1, files: 9, skipped_files: 0, truncated: false });
  assert.equal(c.status, "done");
  assert.equal(c.truncated, true);
  c = applyContent(c, { type: "error", message: "bad" });
  assert.equal(c.status, "error");
});
