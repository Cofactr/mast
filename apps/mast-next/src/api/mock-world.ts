import { buildDomain } from "./domain-synthetic";
import type { Agent, Ask, World } from "../world";
import { missingAsks } from "../concepts/next/proj/sim";
import { DEPOT_ITEMS } from "./mock-items";

/** Mast Next's larger mock world: about 6 projects, a Depot project with 30 tickets, about 27 open items and about 50 chats. Made-up names in Northwind's style. */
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
  for (const a of missingAsks(buildDomain(w))) w.asks.push(a);
  w.asks.forEach((a, i) => {
    a.age = AGE[i % AGE.length];
  });
  const names: [string, string, Agent["state"], string][] = [
    ["s-4102", "DEP-4102 build", "working", "Editing a file"],
    ["s-4113", "DEP-4113 build", "needs", "Needs an answer"],
    ["s-4114", "DEP-4114 build", "working", "Running tests"],
    ["s-4101", "DEP-4101 worker", "needs", "Branch pushed"],
    ["s-4103", "DEP-4103 worker", "needs", "Ready for review"],
    ["s-4109", "DEP-4109 worker", "needs", "Ready for review"],
    ["s-4111", "DEP-4111 worker", "needs", "Ready to merge"],
    ["s-ng1", "tabs-overflow", "needs", "Branch pushed"],
    ["s-ng2", "inbox-groups", "working", "Editing a file"],
    ["s-bn", "nightly-scroll", "working", "Recording a scenario"],
    ["s-ops1", "docs-links-fix", "needs", "Ready to merge"],
    ["s-ops2", "ops-bot", "waiting", "Waiting for the token window"],
  ];
  const ags = names.map(([id, n, st, v]) => agent(id, n, st, v, { sub: "worker on a project item" }));
  const old = DEPOT_ITEMS.filter((t) => t.at === "merged")
    .flatMap((t) => [
      agent(`s-old-${t.id}`, `${t.id} build`, "idle", "Idle", { old: true, started: "yesterday", sub: `merged · ${t.title}` }),
      agent(`s-oldr-${t.id}`, `${t.id} review notes`, "idle", "Idle", { old: true, started: "2 days ago", sub: `merged · ${t.title}` }),
    ])
    .slice(0, 28);
  const known = new Set(w.agents.map((a) => a.id));
  for (const a of [...ags, ...old]) if (!known.has(a.id)) w.agents.push(a);
}
