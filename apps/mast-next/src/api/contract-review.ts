/** One artifact revision returned by the engine. */
export interface ArtifactContent {
  artifactId: string;
  kind: string;
  revision: number;
  mimeType: string;
  encoding: string;
  content: string;
}
export interface ReviewEvidence {
  target: { label: string; headBranch: string; baseBranch: string; prUrl?: string };
  diff: {
    files: { path: string; additions: number; deletions: number; binary: boolean }[];
    checksum: string;
    truncated: boolean;
    patch?: string;
  };
  state: { reviewedHead?: string; reviewedAt?: number; viewedFiles: string[] } | null;
  pr: { state: string; ciStatus: string; reviewDecision?: string; myReviewState: string } | null;
  threads:
    | {
        id: string;
        path: string;
        line: number | null;
        resolved: boolean;
        outdated: boolean;
        comments: { id: string; author: string; body: string }[];
      }[]
    | null;
  drafts: { id: string; body: string; anchor: { file: string; startLine: number; endLine: number } }[] | null;
  since: boolean;
}
export interface ReviewFile {
  oldText?: string;
  newText?: string;
  stale: boolean;
  binary: boolean;
  truncated: boolean;
}
