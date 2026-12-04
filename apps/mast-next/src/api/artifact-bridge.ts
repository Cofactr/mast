import type { Artifact, ArtifactComment, ArtifactsApi, PlanQuestion, PlanSection } from "./artifacts.ts";
import type { ArtifactsSnapshot, ArtifactView, ParsedArtifactContent } from "./contract-artifacts.ts";

/** The bridge's artifact reads. The writes come later; until then the adapter says "Use Mast". */
export interface ArtifactReads {
  getParsedArtifactContent(artifactId: string): Promise<ParsedArtifactContent>;
  watchArtifacts(spaceId: string, callback: (snapshot: ArtifactsSnapshot) => void): () => void;
}
const notYet = () => Promise.reject(new Error("Mast can’t do that from here yet. Use Mast."));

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
  return {
    canWrite: false,
    get: async (id, spaceId) => {
      const [parsed, view] = await Promise.all([reads.getParsedArtifactContent(id), viewOf(reads, spaceId, id)]);
      const base = { id, revision: view?.currentRevision ?? parsed.content.revision, comments: commentsOf(view) };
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
    submitSheet: notYet,
    answerQuestions: notYet,
    pickOption: notYet,
    addComment: notYet,
    resolveComment: notYet,
  };
}
