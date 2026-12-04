import type { Artifact, ArtifactComment, ArtifactsApi, PlanQuestion, PlanSection } from "./artifacts.ts";
import type {
  ArtifactAction,
  ArtifactActionResult,
  ArtifactDrift,
  ArtifactMutation,
  ArtifactsSnapshot,
  ArtifactView,
  ParsedArtifactContent,
} from "./contract-artifacts.ts";

/** The bridge's artifact reads. The writes come later; until then the adapter says "Use Mast". */
export interface ArtifactReads {
  getParsedArtifactContent(artifactId: string): Promise<ParsedArtifactContent>;
  watchArtifacts(spaceId: string, callback: (snapshot: ArtifactsSnapshot) => void): () => void;
  getArtifactDrift?(artifactId: string): Promise<ArtifactDrift>;
  artifactAction?(action: ArtifactAction): Promise<ArtifactActionResult>;
}
const newId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The artifact's live state (comments, answers, decisions, pick) from the space's first stream frame. Null when it does not show up in time. */
function viewOf(reads: ArtifactReads, spaceId: string | undefined, id: string, ms = 3000): Promise<ArtifactView | null> {
  if (!spaceId) return Promise.resolve(null);
  return new Promise((done) => {
    let stop: (() => void) | null = null;
    let finished = false;
    const end = (v: ArtifactView | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // the stream may call back before it returns its stop function
      setTimeout(() => stop?.(), 0);
      done(v);
    };
    const timer = setTimeout(() => end(null), ms);
    stop = reads.watchArtifacts(spaceId, (snap) => {
      const v = snap.artifacts.find((a) => a.id === id);
      if (v) end(v);
    });
  });
}
const commentsOf = (v: ArtifactView | null): ArtifactComment[] =>
  (v?.comments ?? []).map((c) => ({
    id: c.id,
    anchor: c.anchor.id ?? c.anchor.selector ?? "",
    quote: c.quote,
    text: c.text,
    resolved: c.status === "resolved",
    at: c.at,
  }));

const TITLE_KEYS = ["title", "name", "heading", "label"];
const BODY_KEYS = ["text", "detail", "description", "summary", "body", "rationale", "recommendation", "status"];
const GROUPS = ["findings", "decisions", "tickets", "contracts", "questions"] as const;
/** A plan's structured section as a heading and a few lines. The engine's items are free-form objects; strings are all that is drawn. */
export function planSections(plan: NonNullable<ParsedArtifactContent["plan"]>): PlanSection[] {
  const out: PlanSection[] = [];
  if (plan.summary) out.push({ id: "summary", heading: "Summary", markdown: plan.summary });
  for (const g of GROUPS) {
    const items = plan[g];
    if (!items?.length) continue;
    out.push({
      id: g,
      heading: g[0].toUpperCase() + g.slice(1),
      markdown: items
        .map((it) => {
          const rec = it as Record<string, unknown>;
          const str = (k: string) => (typeof rec[k] === "string" && rec[k] ? (rec[k] as string) : null);
          const title = TITLE_KEYS.map(str).find(Boolean) ?? it.id;
          const body = BODY_KEYS.map(str).filter(Boolean);
          return `- **${title}**${body.length ? `: ${body.join(". ")}` : ""}`;
        })
        .join("\n"),
    });
  }
  return out;
}

/** Turn the bridge's reads into what the views draw. */
export function artifactsFromBridge(reads: ArtifactReads): ArtifactsApi {
  const spaces = new Map<string, string>();
  const ops = new Map<string, string>();
  const currentRevision = new Map<string, number>();
  /** One write, under one operation id per artifact, revision and change: a retry after an unconfirmed save sends the same id. */
  const write = async (id: string, revision: number, mutation: ArtifactMutation, needsDrift = false): Promise<{ notified: boolean }> => {
    const spaceId = spaces.get(id);
    if (!reads.artifactAction) throw new Error("Mast can’t do that from here yet. Use Mast.");
    if (!spaceId) throw new Error("This artifact changed. Reload it.");
    const key = `${id}\n${revision}\n${JSON.stringify(mutation)}`;
    const operationId = ops.get(key) ?? newId();
    ops.set(key, operationId);
    const drift = needsDrift ? await reads.getArtifactDrift?.(id) : undefined;
    const r = await reads.artifactAction({
      spaceId,
      artifactId: id,
      revision,
      operationId,
      mutation,
      ...(needsDrift ? { drift: drift ?? null } : {}),
    });
    ops.delete(key);
    return { notified: r.notified };
  };
  return {
    canWrite: !!reads.artifactAction,
    get: async (id, spaceId) => {
      if (spaceId) spaces.set(id, spaceId);
      const [parsed, view] = await Promise.all([reads.getParsedArtifactContent(id), viewOf(reads, spaceId, id)]);
      const base = { id, revision: view?.currentRevision ?? parsed.content.revision, comments: commentsOf(view) };
      currentRevision.set(id, base.revision);
      if (parsed.sheet) {
        const latest = new Map((view?.decisions ?? []).map((d) => [d.rowId, d]));
        return {
          ...base,
          kind: "sheet",
          title: parsed.sheet.title,
          rows: parsed.sheet.rows.map((r) => {
            const d = latest.get(r.id);
            return {
              id: r.id,
              section: "Rows",
              title: r.title,
              question: r.question,
              recommendation: r.recommendation,
              recommendedOption: r.recommendedOption,
              options: r.options,
              decided: d ? { outcome: d.outcome, label: d.label ?? null, note: d.note ?? null } : null,
            };
          }),
        } satisfies Artifact;
      }
      if (parsed.plan) {
        const answered = new Map((view?.answers ?? []).map((a) => [a.id, a.answer]));
        const questions: PlanQuestion[] = parsed.questions.map((q) => ({ id: q.id, text: q.text, answer: answered.get(q.id) ?? null }));
        return { ...base, kind: "plan", title: parsed.plan.title, sections: planSections(parsed.plan), questions };
      }
      if (parsed.options)
        return {
          ...base,
          kind: "options",
          title: parsed.options.title,
          question: parsed.options.question ?? "Which one?",
          options: parsed.options.options.map((o) => ({ id: o.id, label: o.label })),
          picked: view?.picked ? { optionId: view.picked.optionId, label: view.picked.label, note: view.picked.note ?? null } : null,
        };
      const c = parsed.content;
      return {
        ...base,
        kind: "other",
        title: view?.title ?? "Artifact",
        ...(c.kind === "markdown" && c.encoding !== "base64"
          ? { markdown: c.content }
          : c.encoding === "base64"
            ? {}
            : { text: c.content }),
      };
    },
    submitSheet: (id, revision, decisions) =>
      write(id, revision, {
        kind: "submitSheet",
        decisions: decisions.map((d) => ({
          rowId: d.rowId,
          outcome: d.outcome,
          ...(d.optionId ? { optionId: d.optionId } : {}),
          ...(d.label ? { label: d.label } : {}),
          overrideRecommendation: d.overrideRecommendation,
          note: d.note ?? null,
        })),
      }),
    answerQuestions: (id, revision, answers) => write(id, revision, { kind: "answerQuestions", answers }),
    pickOption: (id, optionId, label, note) =>
      write(id, currentRevision.get(id) ?? 0, { kind: "pickOption", optionId, label, note: note ?? null }, true),
    addComment: async (id, anchor, quote, text) => {
      await write(id, currentRevision.get(id) ?? 0, { kind: "addComment", anchor: { id: anchor }, quote, text });
      return { id: `new-${Date.now()}`, anchor, quote, text, resolved: false, at: Date.now() };
    },
    resolveComment: (id, commentId, resolved) => write(id, currentRevision.get(id) ?? 0, { kind: "resolveComment", commentId, resolved }),
  };
}
