/** Synthetic content shared by both concepts (everything here is made up, based on the owner's real work). */
export interface DL {
  t: "ctx" | "add" | "del" | "hunk";
  s: string;
  note?: string;
}
export interface DFile {
  path: string;
  add: number;
  del: number;
  lines: DL[];
}

export const DIFF_R1: DFile[] = [
  {
    path: "crates/mcp/src/display_tests.rs",
    add: 118,
    del: 4,
    lines: [
      { t: "hunk", s: "@@ fn display_tests(args: TestsArgs) @@" },
      { t: "ctx", s: "    let run = store.latest_run(&args.suite)?;" },
      { t: "del", s: '    Ok(json!({ "text": format!("{} passed", run.passed) }))' },
      { t: "add", s: "    Ok(card(Card::Tests { passed: run.passed, total: run.total, failed: run.failed," },
      { t: "add", s: "        duration: run.duration, history: store.pass_rates(&args.suite, 12)? }))" },
    ],
  },
  {
    path: "crates/ui/src/cards/tests_card.rs",
    add: 164,
    del: 0,
    lines: [
      { t: "hunk", s: "@@ new file @@" },
      { t: "add", s: "pub fn pick(cx: &mut Context, range: Range) -> Rank {", note: "Name this nextTab, not pick()." },
      { t: "add", s: "    cx.cycle(range, 1)" },
      { t: "add", s: "}" },
    ],
  },
  {
    path: "crates/ui/src/cards/mod.rs",
    add: 6,
    del: 2,
    lines: [
      { t: "hunk", s: "@@ pub mod @@" },
      { t: "add", s: "pub mod tests_card;" },
      { t: "add", s: "pub mod release_card;" },
      { t: "ctx", s: "pub mod status_card;" },
    ],
  },
];
export const DIFF_R2: DFile[] = [
  {
    path: "crates/ui/src/cards/tests_card.rs",
    add: 3,
    del: 3,
    lines: [
      { t: "hunk", s: "@@ range cycling @@" },
      { t: "del", s: "pub fn pick(cx: &mut Context, range: Range) -> Rank {" },
      { t: "add", s: "pub fn next_tab(cx: &mut Context, range: Range) -> Rank {" },
      { t: "del", s: "    cx.cycle(range, 1)" },
      { t: "add", s: "    cx.cycle(range, 1) // chevron on the card header" },
      { t: "ctx", s: "}" },
    ],
  },
];
export const EXCERPT_IMPL = [
  { who: "agent", text: "Renamed pick() to next_tab() and updated 3 call sites. Re-ran mast-ui: 2860 of 2860 pass." },
  { who: "you", text: "Name this nextTab, not pick(). (review comment, round 1)" },
];
export const PLAN_STEPS = [
  "Tests card: pass rate, delta, 12-run sparkline",
  "Release deck: build, tests, soak, install",
  "Worker report and questions cards",
  "Wire display_* tools to the card renderer",
  "Surfaced feed: fold everything else into a log row",
];
export const BEFORE_AFTER: [string, string, string][] = [
  ["Tests passing", "2851", "2860"],
  ["Build", "3m 05s", "3m 12s"],
  ["Soak CPU", "12.2 %", "12.1 %"],
  ["Disk free", "77 GB", "139 GB"],
];
export const HISTORY = [
  { id: "h1", title: "Merge: fix-readme-typo", by: "rule:allow-docs-merge", when: "07:58", label: "Merged" },
  { id: "h2", title: "Approve plan: d5 shell", by: "you", when: "yesterday", label: "Approved" },
  { id: "h3", title: "Delete 41 GB of build caches", by: "you", when: "yesterday", label: "Approved (2 presses)" },
];
export const RULES = [
  { id: "allow-docs-merge", text: "Merge branches that only touch docs/**, when tests pass", last: "07:58 today", used: 14 },
  { id: "allow-install-after-green", text: "Install a release after build, tests and soak all pass", last: "yesterday", used: 9 },
  {
    id: "never-delete-outside-target",
    text: "Deleting anything outside a worktree target/ always asks, two presses",
    last: "yesterday",
    used: 3,
    ask: true,
  },
];

/** Walkthrough of the Card display-cards diff: a step list and a map highlighting the current step. */
export interface WNodeD {
  id: string;
  label: string;
  sub?: string;
  x: number;
  y: number;
  w?: number;
  group: "mcp" | "engine" | "ui";
}
export const MAP_NODES: WNodeD[] = [
  { id: "agent", label: "Agent", sub: "calls display_tests", x: 20, y: 150, group: "mcp" },
  { id: "tool", label: "display_tests", sub: "mcp tool", x: 190, y: 60, group: "mcp" },
  { id: "store", label: "Run store", sub: "passed · total · history", x: 190, y: 240, group: "engine" },
  { id: "card", label: "Card spec", sub: "typed JSON, no prose", x: 380, y: 150, group: "engine" },
  { id: "render", label: "tests_card.rs", sub: "big number, delta, sparkline", x: 570, y: 60, group: "ui" },
  { id: "feed", label: "Surfaced feed", sub: "folds the log row", x: 570, y: 240, group: "ui" },
  { id: "needs", label: "Needs you", sub: "review gate", x: 760, y: 150, group: "ui" },
];
export const MAP_EDGES: [string, string][] = [
  ["agent", "tool"],
  ["tool", "store"],
  ["store", "card"],
  ["tool", "card"],
  ["card", "render"],
  ["card", "feed"],
  ["render", "needs"],
  ["feed", "needs"],
];
export const WALK: { title: string; body: string; node: string; edge?: [string, string]; file?: string }[] = [
  {
    title: "The agent asks for a card, not a paragraph",
    body: "The agent calls display_tests with a suite name. It does not write the numbers; the tool fetches them.",
    node: "agent",
  },
  {
    title: "display_tests takes one argument",
    body: "TestsArgs has a suite and nothing else. There is nowhere to paste a number the agent made up.",
    node: "tool",
    edge: ["agent", "tool"],
    file: "display_tests.rs",
  },
  {
    title: "Facts come from the run store",
    body: "Latest run, pass count, failures, duration and the last 12 pass rates, read from the source of truth.",
    node: "store",
    edge: ["tool", "store"],
    file: "display_tests.rs",
  },
  {
    title: "The result is a typed card spec",
    body: "Card::Tests { passed, total, failed, duration, history }. The UI renders it; the model only picks which card.",
    node: "card",
    edge: ["store", "card"],
    file: "cards/mod.rs",
  },
  {
    title: "One renderer: big number, delta, sparkline",
    body: "tests_card.rs draws 2860 of 2860, a delta chip against the last run and a band for the target. The range chevron cycles 1 h, 12 runs, 7 d.",
    node: "render",
    edge: ["card", "render"],
    file: "tests_card.rs",
  },
  {
    title: "Round 1 comment: rename pick()",
    body: "The chevron handler was called pick(). Review asked for next_tab(); round 2 is a 3-line change.",
    node: "render",
    file: "tests_card.rs",
  },
  {
    title: "The feed folds everything else",
    body: "Tool calls and narration collapse into one “Log (N steps)” row, so the card is the answer.",
    node: "feed",
    edge: ["card", "feed"],
    file: "feed.rs",
  },
  {
    title: "Review lands in Needs you",
    body: "The approved diff raises a Ready to merge gate. One click merges, or a rule does it.",
    node: "needs",
    edge: ["render", "needs"],
  },
];
