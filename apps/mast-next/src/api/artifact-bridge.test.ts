import { test } from "node:test";
import { strict as assert } from "node:assert";
import { artifactsFromBridge, planSections } from "./artifact-bridge.ts";
import type { ArtifactView, ParsedArtifactContent } from "./contract-artifacts.ts";

const content = { artifactId: "a", kind: "html", revision: 3, mimeType: "text/html", encoding: "utf8", content: "" };
const actor = { kind: "user" as const, deviceId: "d" };
const parsed = (over: Partial<ParsedArtifactContent>): ParsedArtifactContent => ({
  content,
  questions: [],
  sheet: null,
  plan: null,
  options: null,
  ...over,
});
const reads = (p: ParsedArtifactContent, view: Partial<ArtifactView> | null) => ({
  getParsedArtifactContent: async () => p,
  watchArtifacts: (_s: string, cb: (s: never) => void) => {
    setTimeout(
      () =>
        view &&
        cb({
          spaceId: "s",
          revision: 1,
          artifacts: [{ id: "a", spaceId: "s", deviceId: "d", title: "T", kind: "x", currentRevision: 7, ...view }],
        } as never),
      0,
    );
    return () => {};
  },
});

test("a sheet shows what was already decided and its comments, at the stream's revision", async () => {
  const sheet = {
    title: "Sheet",
    rows: [1, 2].map((n) => ({
      id: `r${n}`,
      title: `Row ${n}`,
      status: { state: "open", date: null },
      recommendation: null,
      question: "Q?",
      optional: false,
      options: [],
      recommendedOption: null,
    })),
  };
  const api = artifactsFromBridge(
    reads(parsed({ sheet }), {
      decisions: [{ rowId: "r2", outcome: "rejected", overrideRecommendation: true, note: "No", at: 1, revision: 7 }],
      comments: [{ id: "C-1", anchor: { id: "r1" }, quote: "Row 1", text: "Why?", status: "resolved", revision: 7, at: 1, by: actor }],
    }),
  );
  const a = await api.get("a", "s");
  assert.equal(a.kind, "sheet");
  if (a.kind !== "sheet") return;
  assert.equal(a.revision, 7);
  assert.equal(a.rows[0].decided, null);
  assert.deepEqual(a.rows[1].decided, { outcome: "rejected", label: null, note: "No" });
  assert.deepEqual(a.comments[0], { id: "C-1", anchor: "r1", quote: "Row 1", text: "Why?", resolved: true, at: 1 });
  assert.equal(api.canWrite, false);
  await assert.rejects(api.submitSheet("a", 7, []), /Use Mast/);
});
test("plan questions carry their answers; sections come from the structured plan", async () => {
  const plan = {
    kind: "plan" as const,
    title: "P",
    summary: "Do it.",
    scope: null,
    findings: [{ id: "f1", title: "Slow", detail: "It takes 4s" }],
    decisions: null,
    tickets: null,
    contracts: null,
    questions: null,
    blastRadius: null,
    verification: null,
    superseded: null,
  };
  const questions = [
    { id: "q1", text: "Which?", blocking: true, status: "answered" as const, blocks: null },
    { id: "q2", text: "When?", blocking: false, status: "open" as const, blocks: null },
  ];
  const a = await artifactsFromBridge(
    reads(parsed({ plan, questions }), { answers: [{ id: "q1", answer: "Dock", at: 1, by: actor, revision: 7 }] }),
  ).get("a", "s");
  assert.equal(a.kind, "plan");
  if (a.kind !== "plan") return;
  assert.deepEqual(
    a.questions.map((q) => q.answer),
    ["Dock", null],
  );
  assert.deepEqual(
    planSections(plan).map((s) => s.heading),
    ["Summary", "Findings"],
  );
  assert.match(a.sections[1].markdown, /\*\*Slow\*\*: It takes 4s/);
});
test("an options page shows the pick; no stream frame falls back to the content's revision", async () => {
  const options = { title: "O", question: "Which?", options: [{ id: "a", label: "A", path: "a.html" }] };
  const withPick = await artifactsFromBridge(
    reads(parsed({ options }), { picked: { optionId: "a", label: "A", at: 1, by: actor, revision: 7 } }),
  ).get("a", "s");
  assert.equal(withPick.kind === "options" && withPick.picked?.optionId, "a");
  const none = await artifactsFromBridge(reads(parsed({ options }), null)).get("a");
  assert.equal(none.revision, 3);
});

test("writes go through artifactAction with a stable operation id, the space, and drift where required", async () => {
  const sent: { operationId: string; revision: number; spaceId: string; drift?: unknown; mutation: { kind: string } }[] = [];
  let fail = true;
  const sheet = { title: "S", rows: [] };
  const options = { title: "O", options: [{ id: "a", label: "A", path: "a.html" }] };
  let p = parsed({ sheet });
  const api = artifactsFromBridge({
    ...reads(p, { currentRevision: 7 }),
    getParsedArtifactContent: async () => p,
    getArtifactDrift: async (id) => ({ artifactId: id, commitsSince: 2, since: 1 }),
    artifactAction: async (a) => {
      sent.push(a);
      if (fail) throw { code: "unknown", message: "x" };
      return { status: "done", notified: false };
    },
  });
  await api.get("a", "space1");
  const d = [{ rowId: "r1", outcome: "decided" as const, overrideRecommendation: false }];
  await assert.rejects(api.submitSheet("a", 7, d));
  fail = false;
  assert.deepEqual(await api.submitSheet("a", 7, d), { notified: false });
  assert.equal(sent[0].operationId, sent[1].operationId);
  assert.equal(sent[1].spaceId, "space1");
  assert.equal(sent[1].drift, undefined);
  p = parsed({ options });
  await api.pickOption("a", "a", "A");
  assert.deepEqual(sent[2].drift, { artifactId: "a", commitsSince: 2, since: 1 });
  assert.equal(sent[2].mutation.kind, "pickOption");
  assert.equal(api.canWrite, true);
});
