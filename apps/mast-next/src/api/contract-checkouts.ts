export interface CheckoutCandidate {
  path: string;
  kind: "own" | "submodule" | "worktree";
  repoName: string;
  repoSlug?: string;
  branch?: string;
  headSha?: string;
  bound: boolean;
  selected: boolean;
}
export interface CheckoutList {
  candidates: CheckoutCandidate[];
}
export interface CheckoutTarget {
  path: string;
  checkoutId: string;
  source: "agent" | "manual";
  selected: boolean;
  repoName: string;
  branch?: string;
  headSha?: string;
}
export interface CheckoutRefTarget {
  id: string;
  kind: "pr" | "branch";
  label: string;
  path: string;
  checkoutId: string;
  repoName: string;
  headBranch: string;
  headRef: string;
  baseBranch: string;
  baseRef: string;
  selected: boolean;
  prUrl?: string;
  prNumber?: number;
  headSha?: string;
}
export interface ChatCheckoutTargets {
  chatId: string;
  targets: CheckoutTarget[];
  refTargets?: CheckoutRefTarget[];
}
export interface CheckoutSource {
  chatId: string;
  cwd: string;
  checkoutId: string | null;
  branch: string | null;
  deviceId: string;
}
export interface CheckoutDiff {
  checkoutId: string;
  deviceId: string;
  cwd: string;
  patch: string;
  files: { path: string; additions: number; deletions: number }[];
  additions: number;
  deletions: number;
  truncated: boolean;
  checksum: string;
  updatedAt: string;
  submodules?: unknown[];
}
export interface CheckoutGitStatus {
  checkoutId: string;
  deviceId: string;
  revision: string;
  complete: boolean;
  files: { path: string; oldPath: string | null; index: string; worktree: string }[];
}
export interface CheckoutChangeRequest {
  checkoutId: string;
  deviceId: string;
  cwd: string;
  branch: string;
  changeRequest: {
    provider: string;
    number: number;
    title: string;
    url: string;
    state: "open" | "closed" | "merged";
    baseRef: string;
    headRef: string;
  } | null;
  updatedAt: string;
}
export type CheckoutWatch = "targets" | "diffs" | "gitStatus" | "changeRequest";
export type CheckoutFrame =
  ChatCheckoutTargets | null | CheckoutDiff | CheckoutDiff[] | { status: CheckoutGitStatus | null } | CheckoutChangeRequest;
export interface CheckoutEvent {
  source: CheckoutSource;
  frame: CheckoutFrame;
}
export interface WorkspacePlan {
  needsWorktree: boolean;
  probability: number | null;
  source: "jev" | "heuristic";
}
export interface CloseoutPlan {
  isWorktree: boolean;
  worktreePath: string;
  branch: string | null;
  chatLive: boolean;
  dirty: boolean;
  dirtyFiles: string[];
  dirtyInspectionError: string | null;
  unmergedCommits: number;
  unmergedCommitDetails: unknown[];
  mergeInspectionError: string | null;
  defaultBranch: string | null;
  sharedChats: { id: string; title: string }[];
}
export type SelectCheckout = { chatId: string; operationId: string } & (
  | { action: "select" | "unbind"; path: string }
  | { action: "clearSelection" }
  | { action: "bindRef"; input: string; baseBranch?: string; repoPath?: string }
  | { action: "selectRef" | "unbindRef"; refId: string }
);
export type CloseCheckoutResult =
  | { status: "confirmationRequired"; plan: CloseoutPlan }
  | { status: "done"; result: { removed: boolean; branchDeleted: boolean; archived: boolean } };
export interface CheckoutSelectionResult {
  targets: { path: string; source: "agent" | "manual"; selected: boolean }[];
  refTargets?: { id: string; kind: "pr" | "branch"; label: string; selected: boolean }[];
}
