import { DIFF_R1, PLAN_STEPS, type DFile } from "../../common/data";
import type { Ask } from "../../../world";

/** What kind of evidence an inbox item opens. It follows what the gate shows (its inputs), not the step's name. */
export type EvKind =
  "theirpr" | "design" | "plan" | "hd" | "row" | "pr" | "review" | "branch" | "merge" | "docs" | "disk" | "release" | "question";
export const EV_LABEL: Record<EvKind, string> = {
  theirpr: "Open the findings",
  design: "View mocks",
  plan: "Open plan and sheet",
  hd: "Open Human Doc",
  row: "Open sheet row",
  pr: "View diff and tests",
  review: "Open review",
  branch: "View branch diff",
  merge: "View diff and CI",
  docs: "View diff and CI",
  disk: "View disk use",
  release: "Release notes",
  question: "View details",
};
export const EV_TAB: Record<EvKind, string> = {
  theirpr: "Findings",
  design: "Mocks",
  plan: "Plan",
  hd: "Human Doc",
  row: "Sheet row",
  pr: "Diff",
  review: "Review",
  branch: "Branch",
  merge: "Merge",
  docs: "Merge",
  disk: "Disk",
  release: "Release notes",
  question: "Details",
};
export function evKind(a?: Ask, id?: string): EvKind {
  if (!a) return id === "rel" ? "release" : "question";
  const i = a.inputs ?? [];
  if (i.includes("theirpr")) return "theirpr";
  if (i.includes("options")) return "design";
  if (i.includes("row")) return "row";
  if (i.includes("plan")) return "plan";
  if (i.includes("doc")) return "hd";
  if (i.includes("branch")) return "branch";
  if (i.includes("pr")) return "review";
  if (i.includes("ci")) return a.cat === "docs" ? "docs" : "merge";
  if (i.includes("tests") || i.includes("diff")) return "pr";
  if (i.includes("notes")) return "release";
  if (i.includes("disk")) return "disk";
  if (a.id === "q-plan") return "plan";
  if (a.id.startsWith("q-review")) return "review";
  if (a.id === "q-bench") return "disk";
  return "question";
}
export const evId = (it: { id: string }) => it.id;
export const PR_DIFF: DFile[] = DIFF_R1.slice(0, 2);
export const MERGE_DIFF: DFile[] = DIFF_R1.slice(2);
export const DOCS_DIFF: DFile[] = [
  {
    path: "docs/guides/workflows.md",
    add: 9,
    del: 3,
    lines: [
      { t: "hunk", s: "@@ ## Approvals @@" },
      { t: "ctx", s: "A gate asks you before the next step runs." },
      { t: "del", s: "Gates are optional and can be skipped by a rule." },
      { t: "add", s: "A gate can be approved by a rule you wrote. Destructive steps still need two presses." },
      { t: "ctx", s: "See Rules in the Inbox." },
    ],
  },
];
export const TESTS = [
  ["mast-ui", "2860 of 2860 passed", "6m 41s"],
  ["engine", "1204 of 1204 passed", "2m 10s"],
  ["lint", "clean", "38s"],
  ["typecheck", "clean", "1m 02s"],
] as const;
export const CI = [
  ["build", "passed", "3m 12s"],
  ["tests", "passed", "6m 41s"],
  ["lint", "passed", "38s"],
  ["e2e screenshots", "passed", "4m 20s"],
  ["conflicts with main", "none", ""],
] as const;
export const SHEET: [string, string, string][] = Array.from({ length: 12 }, (_, i) => [
  `Row ${i + 1}`,
  [
    "Tile order",
    "Refresh rate",
    "Stock-out threshold",
    "Alert colours",
    "Empty state",
    "Door numbering",
    "Stock-out unit",
    "Late truck rule",
    "Mobile layout",
    "Sound alerts",
    "Time zone",
    "Print layout",
  ][i],
  i === 6 ? "undecided" : "decided",
]);
export { PLAN_STEPS };
export const RELEASE_NOTES: Record<string, string[]> = {
  "Release 123": [
    "Inbox panel and Inbox tab share one list.",
    "Tabs can be pinned and persist across restarts.",
    "Workflow graph opens view-only; Edit brings back the toolbar.",
    "Fix: slash-command focus is kept after sending.",
  ],
  "Release 124": [
    "Inbox groups by project, with batch approve for Open PR? asks.",
    "Board groups tickets by what each waits for.",
    "Map handles six projects with a roomy auto-layout.",
    'Walkthrough "A day with Mast" in the Demo menu.',
  ],
};

export const FINDINGS: { id: string; file: string; line: number; text: string; real: boolean }[] = [
  {
    id: "f1",
    file: "src/auth/login.rs",
    line: 88,
    text: "The rate limit counts failed logins per IP only, so one shared office address locks everyone out.",
    real: true,
  },
  {
    id: "f2",
    file: "src/auth/login.rs",
    line: 131,
    text: "The lock-out message says “try again later” without a time. Say how long.",
    real: true,
  },
  {
    id: "f3",
    file: "src/auth/limits.rs",
    line: 14,
    text: "Nit: `MAX_TRIES` could be `const MAX_FAILED_LOGINS` to match the other constants.",
    real: false,
  },
];
