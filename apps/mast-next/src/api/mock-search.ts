import type { WorkspaceSearchEvent, WorkspaceSearchFrame, WorkspaceSearchRequest } from "./contract-search";

const FILES = [
  "src/alert-tile.tsx",
  "src/alert-tile.test.tsx",
  "src/dock-schedule.tsx",
  "src/low-stock-list.tsx",
  "src/label-printer/queue.ts",
  "docs/alerts.md",
  ...Array.from({ length: 230 }, (_, i) => `src/generated/alert-${i}.ts`),
];
const SYMBOLS = [
  { name: "AlertTile", kind: "function" as const, path: "src/alert-tile.tsx", startLine: 12, endLine: 60 },
  { name: "alertAge", kind: "function" as const, path: "src/alert-tile.tsx", startLine: 62, endLine: 70 },
  { name: "AlertState", kind: "type" as const, path: "src/alert-tile.tsx", startLine: 3, endLine: 10 },
  { name: "queueLabel", kind: "function" as const, path: "src/label-printer/queue.ts", startLine: 8, endLine: 40 },
];
const COMMITS = [
  "Add the alert tile",
  "Stop duplicate alerts",
  "Print dock labels from the pick row",
  "Fix the empty state of the alert tile",
].map((subject, i) => ({
  sha: `a${i}c0ffee${i}1234567890abcdef1234567890abcd`.slice(0, 40),
  parentShas: [],
  subject,
  authorName: "Alex Doe",
  authorEmail: "alex@example.invalid",
  authoredAt: `2026-11-${10 + i}T10:00:00Z`,
  refs: [],
}));
const DELAY = { files: 150, symbols: 120, history: 70, content: 150, fileIndex: 0 } as const;
const source = (chatId: string) => ({ chatId, spaceId: "northwind", projectIds: [], checkoutId: "mock", checkoutPath: "/mock/checkout" });

/**
 * The mock's workspace search: the same debounce and frame shapes as the bridge. A query containing "boom" answers with an error frame, and
 * one containing "slow" holds its answer for two seconds, so a cancelled search can be tested.
 */
export function createMockSearch() {
  return (request: WorkspaceSearchRequest, onEvent: (e: WorkspaceSearchEvent) => void, onError: (e: string) => void): (() => void) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    let stopped = false;
    const emit = (frame: WorkspaceSearchFrame, after = 0) =>
      timers.push(setTimeout(() => !stopped && onEvent({ source: source(request.chatId), frame }), after));
    const q = "query" in request ? request.query.toLowerCase() : "";
    const hold = q.includes("slow") ? 2000 : 0;
    timers.push(
      setTimeout(() => {
        if (q.includes("boom")) return onError("Search failed: the checkout is not readable.");
        switch (request.kind) {
          case "files":
            return emit(
              FILES.filter((p) => p.toLowerCase().includes(q)).map((path, i) => ({
                path,
                name: path.split("/").pop()!,
                kind: "file" as const,
                score: 1000 - i,
              })),
              hold,
            );
          case "symbols": {
            const matches = SYMBOLS.filter((s) => s.name.toLowerCase().includes(q)).map(({ path, ...symbol }) => ({ path, symbol }));
            return emit({ matches, truncated: false }, hold);
          }
          case "history":
            return emit(
              {
                commits: COMMITS.filter((c) => c.subject.toLowerCase().includes(q)),
                branchTips: [],
                headSha: null,
                nextCursor: null,
                totalCount: null,
                headCommitCount: null,
              },
              hold,
            );
          case "content": {
            emit({ type: "progress", files: 40 }, hold);
            // many matches for a short query, to meet the cap
            const lines = FILES.filter((p) => p.endsWith(".ts") || p.endsWith(".tsx")).slice(0, q.length <= 2 ? 260 : 3);
            lines.forEach((path, i) => {
              const text = `const ${q} = readAlert("${q}");`;
              const at = text.indexOf(q);
              emit({ type: "match", path, line: i + 1, preview: text, ranges: [[at, at + q.length]] }, hold);
            });
            return emit({ type: "complete", matches: lines.length, files: 240, skipped_files: 0, truncated: false }, hold);
          }
          case "fileIndex":
            return emit({ files: FILES }, hold);
        }
      }, DELAY[request.kind]),
    );
    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
    };
  };
}
