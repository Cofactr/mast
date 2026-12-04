/** The selected checkout resolved from the chat at search time. */
export interface SearchSource {
  chatId: string;
  spaceId: string | null;
  projectIds: string[];
  checkoutId: string | null;
  checkoutPath: string;
}
export type WorkspaceSearchRequest = { chatId: string } & (
  | { kind: "files"; query: string }
  | { kind: "symbols"; query: string }
  | { kind: "history"; query: string; cursor?: number }
  | { kind: "fileIndex" }
  | {
      kind: "content";
      query: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      include?: string[];
      exclude?: string[];
      changedFiles?: string[] | null;
    }
);
export interface WorkspaceFileMatch {
  path: string;
  name: string;
  kind: "file" | "directory" | "symlink";
  score: number;
}
export interface WorkspaceSymbolMatch {
  path: string;
  symbol: { name: string; kind: "function" | "method" | "type" | "constant" | "test" | "other"; startLine: number; endLine: number };
}
export interface GitHistoryCommit {
  sha: string;
  parentShas: string[];
  subject: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  refs: { kind: string; label: string }[];
}
export interface GitHistoryPage {
  commits: GitHistoryCommit[];
  branchTips: GitHistoryCommit[];
  headSha: string | null;
  nextCursor: number | null;
  totalCount: number | null;
  headCommitCount: number | null;
  comparison?: { base: string; ahead: number; behind: number };
}
export type WorkspaceContentFrame =
  | { type: "progress"; files: number }
  | { type: "match"; path: string; line: number; preview: string; ranges: [number, number][] }
  | { type: "complete"; matches: number; files: number; skipped_files: number; truncated: boolean }
  | { type: "error"; message: string };
export type WorkspaceSearchFrame =
  | WorkspaceFileMatch[]
  | { matches: WorkspaceSymbolMatch[]; truncated: boolean; exactName?: boolean }
  | GitHistoryPage
  | WorkspaceContentFrame
  | { files: string[] }
  | { error: string };
export interface WorkspaceSearchEvent {
  source: SearchSource;
  frame: WorkspaceSearchFrame;
}
