/** One display card of each kind the engine's display_* tools produce, with invented content. Links point at chats and items of the mock snapshot. */
const link = (title: string, target: string) => ({ title, target });
const card = (kind: string, stateLine: string, rows: object[], extra: object = {}) => ({
  version: 2,
  kind,
  stateLine,
  rows,
  state: "ok",
  asOf: "14:10",
  ...extra,
});
export const MOCK_CARDS = [
  card("display_status", "Release 123 is ready to restart. 2 things need you.", [
    { type: "status", state: "waiting", label: "Ready to merge: docs-sweep", detail: null, link: link("Open", "mast://open/chat/a-docs") },
    { type: "status", state: "waiting", label: "Choose a design: DEP-4103", detail: null, link: link("Open", "mast-item:DEP-4103") },
    { type: "status", state: "working", label: "card-polish", detail: "working 12 min", link: link("Open", "mast://open/chat/a-card") },
    { type: "keyValue", key: "Disk", value: "139 GB free" },
  ]),
  card("display_workers", "6 working, 11 waiting, 1 idle", [
    {
      type: "status",
      state: "working",
      label: "DEP-4102 build · claude-opus",
      detail: "12 min",
      link: link("Open", "mast://open/chat/s-4103"),
    },
    {
      type: "status",
      state: "waiting",
      label: "docs-sweep · gpt-6.1-terra",
      detail: "asks you",
      link: link("Open", "mast://open/chat/a-docs"),
    },
    { type: "status", state: "idle", label: "bench-runner", detail: "last active 3 h ago", link: null },
    { type: "status", state: "failed", label: "d5-shell", detail: "errored", link: link("Open", "mast://open/chat/not-in-snapshot") },
  ]),
  card(
    "display_system",
    "Disk: 139 GB free",
    [
      { type: "keyValue", key: "CPU", value: "60%" },
      { type: "keyValue", key: "Memory", value: "13.0 of 32 GB" },
      { type: "compare", label: "Disk free", before: 77, after: 139, unit: "GB", better: "higher" },
    ],
    { diskFreeLabel: "139 GB" },
  ),
  card("display_release", "Release 123: 4 of 6 steps done", [
    {
      type: "checklist",
      items: [
        { label: "Build", done: true },
        { label: "Tests", done: true, detail: "2860 of 2860" },
        { label: "Install", done: false },
      ],
    },
    { type: "progress", label: "Soak", done: 6, total: 10, elapsed: "22 min", eta: "15 min" },
    { type: "keyValue", key: "Restart", value: "ready" },
  ]),
  card("display_job", "Soak test is running", [
    { type: "progress", label: "Scenarios recorded", done: 6, total: 10, elapsed: "22 min", eta: null },
    { type: "keyValue", key: "Disk during run", value: "139 GB free" },
  ]),
  card("display_tests", "2860 of 2860 tests pass", [
    {
      type: "table",
      columns: ["Suite", "Passed", "Time"],
      rows: [
        ["ui", "2410", "41 s"],
        ["engine", "450", "12 s"],
      ],
    },
    { type: "compare", label: "Duration", before: 58, after: 53, unit: "s", better: "lower" },
  ]),
  card("display_worker_report", "DEP-4101 worker finished", [
    { type: "keyValue", key: "Result", value: "Branch pushed, 3 files, tests pass" },
    {
      type: "status",
      state: "done",
      label: "Branch dep-4101-critical-alerts",
      detail: null,
      link: link("Open", "mast://open/chat/s-4101"),
    },
    { type: "keyValue", key: "Next", value: "Open a draft PR" },
  ]),
  card("display_compare", "Alert tile render time", [
    { type: "compare", label: "First paint", before: 180, after: 120, unit: "ms", better: "lower" },
    { type: "compare", label: "Bundle size", before: 41.2, after: 44.8, unit: "KB", better: "lower" },
  ]),
  card("display_questions", "2 questions need you", [
    {
      type: "options",
      question: "Show stock-out as cases or each?",
      options: [
        { id: "cases", label: "Cases" },
        { id: "each", label: "Each" },
      ],
      recommended: "cases",
      actionId: null,
    },
    { type: "status", state: "waiting", label: "Choose a design: DEP-4103", detail: null, link: link("Open", "mast-item:DEP-4103") },
  ]),
];
