/**
 * Decision sheets, plans and option pages as the views read them. Defined here, not in the contract: when the bridge's artifact functions
 * land, one adapter turns them into this, and the views do not change. Anything the bridge cannot do shows "Use Mast".
 */
export interface Opt {
  id: string;
  label: string;
  detail?: string | null;
}
export interface ArtifactComment {
  id: string;
  /** The row, section or question it was made on. */
  anchor: string;
  quote: string;
  text: string;
  resolved: boolean;
  at: number;
}
export interface SheetRow {
  id: string;
  /** The group the row sits in: "Rules", "Models" and so on. */
  section: string;
  title: string;
  detail?: string | null;
  question?: string | null;
  recommendation?: string | null;
  recommendedOption?: string | null;
  options: Opt[];
  /** Set once the row has a recorded decision. */
  decided?: { outcome: "decided" | "rejected" | "option"; label?: string | null; note?: string | null } | null;
}
export interface PlanSection {
  id: string;
  heading: string;
  markdown: string;
}
export interface PlanQuestion {
  id: string;
  text: string;
  options?: string[];
  answer?: string | null;
}
interface Base {
  id: string;
  title: string;
  /** Changes whenever the author edits it; a write made against an older one is refused. */
  revision: number;
  comments: ArtifactComment[];
}
export type Artifact =
  | (Base & { kind: "sheet"; rows: SheetRow[] })
  | (Base & { kind: "plan"; sections: PlanSection[]; questions: PlanQuestion[] })
  | (Base & {
      kind: "options";
      question: string;
      options: Opt[];
      picked?: { optionId: string; label: string; note?: string | null } | null;
    })
  | (Base & { kind: "other"; markdown?: string; text?: string });

export interface SheetDraft {
  rowId: string;
  outcome: "decided" | "rejected" | "option";
  optionId?: string | null;
  label?: string | null;
  /** Chosen something other than the recommendation. */
  overrideRecommendation: boolean;
  note?: string | null;
}
/** `notified: false`: saved, but the chat that owns the artifact was not told. */
export interface WriteResult {
  notified?: boolean;
}
/** What the views can do with an artifact. A write made against an old revision rejects with DRIFT. */
export interface ArtifactsApi {
  /** False while the bridge has no write functions: the views show content and comments, and say "Use Mast" for the rest. */
  canWrite?: boolean;
  /** `spaceId` is the space of the item the artifact belongs to; the bridge's artifact stream is per space. */
  get(id: string, spaceId?: string): Promise<Artifact>;
  submitSheet(id: string, revision: number, decisions: SheetDraft[]): Promise<WriteResult>;
  answerQuestions(id: string, revision: number, answers: { questionId: string; answer: string }[]): Promise<WriteResult>;
  pickOption(id: string, optionId: string | null, label: string, note?: string): Promise<WriteResult>;
  addComment(id: string, anchor: string, quote: string, text: string): Promise<ArtifactComment>;
  resolveComment(id: string, commentId: string, resolved: boolean): Promise<WriteResult>;
}
/** The message for a write against an artifact that changed since it was loaded. */
export const driftMessage = (kind: "sheet" | "plan") => `This ${kind} changed. Reload it.`;
export class DriftError extends Error {
  constructor(kind: "sheet" | "plan") {
    super(driftMessage(kind));
    this.name = "DriftError";
  }
}
