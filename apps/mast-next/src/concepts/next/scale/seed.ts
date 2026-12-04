import { resolveAsk } from "../../../player";
import { store, type Agent, type Ask, type World } from "../../../world";
import { askForRound, dependentsOf, itemOf, missingAsks, modelFor, nextGateAsk, PROJECTS, stateOf, WAREHOUSE } from "../proj/sim";
import { isGate } from "../proj/model";

/** Mast Next's larger mock world: about 6 projects, a Warehouse project with 30 tickets, about 27 open items and about 50 chats. Made-up names in Cofactr's style. */
export const SEEDED = "next-scale";
const ask = (
  id: string,
  title: string,
  detail: string,
  owner: string,
  kind: Ask["kind"],
  options: Ask["options"],
  project: string,
  extra: Partial<Ask> = {},
): Ask => ({ id, kind, title, detail, owner, age: "now", options, project, ...extra });
const pr = (id: string, branch: string, project: string): Ask =>
  ask(
    id,
    `Open PR: ${branch}?`,
    "Branch pushed (committed and pushed without asking). Open a draft PR?",
    branch,
    "Approval",
    [
      { key: "approve", label: "Open draft PR", primary: true },
      { key: "hold", label: "Hold" },
    ],
    project,
    { cat: "pr", ticket: branch },
  );
const AGE = ["4 m", "9 m", "12 m", "25 m", "40 m", "1 h", "2 h", "3 h"];
const agent = (id: string, name: string, state: Agent["state"], verb: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  name,
  hue: state === "working" ? "cobalt" : state === "idle" ? "silicon" : "bromine",
  perm: "auto",
  state,
  verb,
  model: "Terra",
  win: 1,
  tools: ["t-mast"],
  used: [],
  subs: [],
  conv: [],
  started: "1 h ago",
  calls: 12,
  syn: true,
  ...extra,
});

export function seedScale(w: World) {
  if (w.proj) return;
  w.proj = {};
  w.rules = [];
  for (const a of w.asks) {
    a.project = a.id === "q-preview" ? "nextgen" : "mast";
    if (a.id === "q-merge-docs") {
      a.ticket = "docs-sweep";
      a.step = "ready";
      a.cat = "handoff";
      a.inputs = ["diff", "ci"];
    }
  }
  const pr = (id: string, branch: string): Ask => ({
    ...ask(
      id,
      `Open PR: ${branch}?`,
      "Branch pushed (committed and pushed without asking). Open a draft PR?",
      branch,
      "Approval",
      [
        { key: "approve", label: "Open draft PR", primary: true },
        { key: "hold", label: "Hold" },
      ],
      "nextgen",
      { cat: "approve", ticket: branch },
    ),
    inputs: ["diff", "tests"],
    batch: "Open PR? asks",
  });
  const add: Ask[] = [
    pr("q-ng-pr-1", "tabs-overflow"),
    pr("q-ng-pr-2", "inbox-groups"),
    pr("q-ng-pr-3", "board-groups"),
    pr("q-ng-pr-4", "walkthrough-bar"),
    {
      ...ask(
        "q-ng-rv-1",
        "Ready for review: PR #31 (map-spacing)",
        "Draft PR · headless screenshots of the map at 1725 by 890 attached.",
        "map-spacing",
        "Approval",
        [
          { key: "approve", label: "Approve", primary: true },
          { key: "changes", label: "Request changes" },
        ],
        "nextgen",
        { cat: "review", ticket: "map-spacing" },
      ),
      inputs: ["pr", "diff", "tests"],
    },
    ask(
      "q-bn-1",
      "Keep last week’s 3 nightly recordings?",
      "They use 38 GB. The disk guard stops jobs at 50 GB free.",
      "bench-runner",
      "Question",
      [
        { key: "keep", label: "Keep", primary: true },
        { key: "delete", label: "Delete", danger: true },
      ],
      "bench",
    ),
    ask(
      "q-bn-2",
      "Raise the disk guard to 60 GB?",
      "Two nights this week ended within 8 GB of the limit.",
      "bench-runner",
      "Question",
      [
        { key: "raise", label: "Raise to 60 GB", primary: true },
        { key: "keep", label: "Keep 50 GB" },
      ],
      "bench",
    ),
    {
      ...ask(
        "q-ops-docs-1",
        "Ready to merge: docs-links-fix",
        "2 files, all under docs/ · tests 2860/2860 · no conflicts",
        "docs-links-fix",
        "Ready to merge",
        [
          { key: "approve", label: "Merge", primary: true },
          { key: "hold", label: "Hold" },
        ],
        "ops",
        { cat: "docs" },
      ),
      inputs: ["diff", "ci"],
    },
    {
      ...ask(
        "q-ops-docs-2",
        "Ready to merge: readme-typos",
        "1 file, under docs/ · tests 2860/2860",
        "readme-typos",
        "Ready to merge",
        [
          { key: "approve", label: "Merge", primary: true },
          { key: "hold", label: "Hold" },
        ],
        "ops",
        { cat: "docs" },
      ),
      inputs: ["diff", "ci"],
    },
    ask(
      "q-ops-3",
      "Rotate the staging token this week?",
      "It expires on Friday. Rotating takes the staging jobs offline for 2 minutes.",
      "ops-bot",
      "Question",
      [
        { key: "rotate", label: "Rotate", primary: true },
        { key: "later", label: "Later" },
      ],
      "ops",
    ),
  ];
  const have0 = new Set(w.asks.map((a) => a.id));
  for (const a of add.reverse()) if (!have0.has(a.id)) w.asks.push(a);
  for (const a of missingAsks(w)) w.asks.push(a);
  w.asks.forEach((a, i) => {
    a.age = AGE[i % AGE.length];
  });
  const names: [string, string, Agent["state"], string][] = [
    ["s-4102", "ENG-4102 build", "working", "Editing a file"],
    ["s-4113", "ENG-4113 build", "needs", "Needs an answer"],
    ["s-4114", "ENG-4114 build", "working", "Running tests"],
    ["s-4101", "ENG-4101 worker", "needs", "Branch pushed"],
    ["s-4103", "ENG-4103 worker", "needs", "Ready for review"],
    ["s-4109", "ENG-4109 worker", "needs", "Ready for review"],
    ["s-4111", "ENG-4111 worker", "needs", "Ready to merge"],
    ["s-ng1", "tabs-overflow", "needs", "Branch pushed"],
    ["s-ng2", "inbox-groups", "working", "Editing a file"],
    ["s-bn", "nightly-scroll", "working", "Recording a scenario"],
    ["s-ops1", "docs-links-fix", "needs", "Ready to merge"],
    ["s-ops2", "ops-bot", "waiting", "Waiting for the token window"],
  ];
  const ags = names.map(([id, n, st, v]) => agent(id, n, st, v, { sub: "worker on a project item" }));
  const old = WAREHOUSE.filter((t) => t.at === "merged")
    .flatMap((t) => [
      agent(`s-old-${t.id}`, `${t.id} build`, "idle", "Idle", { old: true, started: "yesterday", sub: `merged · ${t.title}` }),
      agent(`s-oldr-${t.id}`, `${t.id} review notes`, "idle", "Idle", { old: true, started: "2 days ago", sub: `merged · ${t.title}` }),
    ])
    .slice(0, 28);
  const known = new Set(w.agents.map((a) => a.id));
  for (const a of [...ags, ...old]) if (!known.has(a.id)) w.agents.push(a);
}
/** Undo the seed when Mast Next closes, so other concepts see their own small world. */
export function unseedScale(w: World) {
  if (!w.proj) return;
  w.asks = w.asks.filter((a) => !a.project);
  w.agents = w.agents.filter((a) => !a.id.startsWith("s-"));
  delete w.proj;
  delete w.rules;
}

/* ---------- what happens after an ask is answered ---------- */
/** More reactions, added by the walkthrough module (kept apart to avoid an import cycle). */
export const extraHooks: ((id: string, key: string) => void)[] = [];
export const simFlags = { fast: false };
const speed = () => Number(new URLSearchParams(location.search).get("showspeed")) || 1;
/** Run later, or right now when the walkthrough is replaying earlier steps. */
export const later = (ms: number, f: () => void) => {
  if (simFlags.fast) f();
  else setTimeout(f, ms / speed());
};
export function onAnswered(id: string, key: string) {
  for (const h of extraHooks) h(id, key);
  const w0 = store.get();
  const a = w0.asks.find((x) => x.id === id);
  if (!a?.project || !a.step || !a.ticket || !PROJECTS[a.project]) return;
  const pid = a.project;
  const seed = itemOf(w0, pid, a.ticket);
  if (!seed) return;
  const M = modelFor(pid);
  const add = (n: ReturnType<typeof nextGateAsk>) => {
    if (n)
      store.mutate((w) => {
        if (!w.asks.some((q) => q.id === n.id)) w.asks.unshift(n);
      });
  };
  if (a.cat === "review" && key === "changes") {
    later(4200, () =>
      add(
        askForRound(
          store.get(),
          store.get().asks.find((q) => q.id === id)!,
          (a.round ?? 1) + 1,
        ),
      ),
    );
    return;
  }
  if (key === "hold") return;
  const st = stateOf(w0, pid, M, seed);
  if (st.merged) {
    for (const d of dependentsOf(w0, a)) later(4200, () => add(nextGateAsk(store.get(), pid, d)));
    return;
  }
  if (st.cur && isGate(st.cur.node))
    store.mutate((w) => {
      for (const n of missingAsks(w)) w.asks.unshift(n);
    });
  else later(a.cat === "ask" ? 2500 : 3500, () => add(nextGateAsk(store.get(), pid, seed)));
}
/** "Always approve docs-only merges": this item is merged, the other open docs-only merges are approved by the rule, and the next one that arrives is approved on sight. */
export function addDocsRule(id: string) {
  store.mutate((w) => {
    if (!w.rules) w.rules = [];
    if (!w.rules.some((r) => r.id === "allow-docs-only"))
      w.rules.push({ id: "allow-docs-only", text: "Approve merges that only change files under docs/" });
  });
  resolveAsk(id, "approve", "you");
  for (const a of store.get().asks.filter((x) => !x.res && x.cat === "docs")) resolveAsk(a.id, "approve", "rule:allow-docs-only");
  later(1200, () => {
    store.mutate((w) => {
      if (!w.asks.some((x) => x.id === "q-ops-docs-3"))
        w.asks.unshift(
          ask(
            "q-ops-docs-3",
            "Ready to merge: changelog-wording",
            "1 file, under docs/ · tests 2860/2860",
            "changelog-wording",
            "Ready to merge",
            [
              { key: "approve", label: "Merge", primary: true },
              { key: "hold", label: "Hold" },
            ],
            "ops",
            { cat: "docs" },
          ),
        );
    });
    resolveAsk("q-ops-docs-3", "approve", "rule:allow-docs-only");
  });
}
