import type { ArtifactContent } from "./contract-review";
import type { WorkOutlineActor } from "./contract";

export interface ArtifactQuestion {
  id: string;
  text: string;
  blocking: boolean;
  status: "open" | "answered" | "resolved";
  blocks: string | null;
}
export interface SheetRow {
  id: string;
  title: string;
  status: { state: string; date: string | null };
  recommendation: string | null;
  question: string | null;
  optional: boolean;
  options: { id: string; label: string; detail: string | null }[];
  recommendedOption: string | null;
}
export interface PlanSection {
  id: string;
  [key: string]: unknown;
}
export interface ArtifactPlan {
  kind: "plan";
  title: string;
  summary: string;
  scope: unknown | null;
  findings: PlanSection[] | null;
  decisions: PlanSection[] | null;
  tickets: PlanSection[] | null;
  contracts: PlanSection[] | null;
  questions: PlanSection[] | null;
  blastRadius: unknown[] | null;
  verification: unknown[] | null;
  superseded: unknown[] | null;
}
export interface ParsedArtifactContent {
  content: ArtifactContent;
  questions: ArtifactQuestion[];
  sheet: { title: string; rows: SheetRow[] } | null;
  plan: ArtifactPlan | null;
  options: {
    title: string;
    question?: string;
    designWidth?: number;
    options: { id: string; label: string; path: string; designWidth?: number }[];
  } | null;
}
export interface ArtifactComment {
  id: string;
  anchor: { id?: string; selector?: string; prefix?: string; exact?: string; suffix?: string };
  quote: string;
  text: string;
  status: "open" | "resolved";
  revision: number;
  at: number;
  by: WorkOutlineActor;
}
export interface ArtifactView {
  id: string;
  spaceId: string;
  deviceId: string;
  workItemId?: string;
  chatId?: string;
  title: string;
  kind: string;
  currentRevision: number;
  comments?: ArtifactComment[];
  answers?: { id: string; answer: string; at: number; by: WorkOutlineActor; revision: number }[];
  decisions?: {
    rowId: string;
    outcome: "decided" | "rejected" | "option";
    optionId?: string;
    label?: string;
    overrideRecommendation: boolean;
    note?: string;
    at: number;
    revision: number;
  }[];
  picked?: { optionId: string; label: string; note?: string; at: number; by: WorkOutlineActor; revision: number };
  archivedAt?: number;
}
export interface ArtifactsSnapshot {
  spaceId: string;
  revision: number;
  artifacts: ArtifactView[];
}
export interface ArtifactDrift {
  artifactId: string;
  commitsSince: number;
  branch?: string;
  latestCommitAt?: number;
  since: number;
}

export type ArtifactMutation =
  | {
      kind: "submitSheet";
      decisions: {
        rowId: string;
        outcome: "decided" | "rejected" | "option";
        optionId?: string;
        label?: string;
        overrideRecommendation: boolean;
        note?: string | null;
      }[];
    }
  | { kind: "answerQuestions"; answers: { questionId: string; answer: string }[] }
  | { kind: "answerQuestion"; questionId: string; questionText: string; answer: string }
  | { kind: "pickOption"; optionId: string | null; label: string; note: string | null }
  | { kind: "addComment"; anchor: ArtifactComment["anchor"]; quote: string; text: string }
  | { kind: "resolveComment"; commentId: string; resolved: boolean };
export interface ArtifactAction {
  spaceId: string;
  artifactId: string;
  revision: number;
  operationId: string;
  drift?: ArtifactDrift | null;
  mutation: ArtifactMutation;
}
export interface ArtifactActionResult {
  status: "done";
  notified: boolean;
}
export interface ArtifactActionFailure {
  code: "readOnly" | "failed" | "stale" | "unknown";
  message: string;
}
