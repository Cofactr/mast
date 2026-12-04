import type { ArtifactDrift, ArtifactsSnapshot, ParsedArtifactContent } from "./contract-artifacts";
import { DriftError, type Artifact, type ArtifactComment, type ArtifactsApi, type SheetRow } from "./artifacts";

const NOW = Date.UTC(2026, 11, 3, 15, 0, 0);
const yn = [
  { id: "yes", label: "Yes", detail: null },
  { id: "no", label: "No", detail: null },
];
const row = (id: string, section: string, title: string, question: string, extra: Partial<SheetRow> = {}): SheetRow => ({
  id,
  section,
  title,
  question,
  options: yn,
  recommendedOption: "yes",
  recommendation: "Yes. It matches how the other screens already behave.",
  ...extra,
});
const seed = (): Record<string, Artifact> => ({
  "art-sheet": {
    id: "art-sheet",
    kind: "sheet",
    title: "Depot dashboard: decisions",
    revision: 11,
    comments: [
      { id: "C-1", anchor: "r3", quote: "Stock-out banner", text: "Does this clear when stock comes back?", resolved: false, at: NOW },
    ],
    rows: [
      row("r1", "Rules", "Stock-out banner", "Show the banner for each case, or once per item?", {
        options: [
          { id: "cases", label: "Each case", detail: "One banner per case" },
          { id: "item", label: "Once per item", detail: "One banner per item" },
        ],
        recommendedOption: "item",
      }),
      row("r2", "Rules", "Dock schedule", "Hide docks with no trucks today?"),
      row("r3", "Rules", "Overdue picks", "Count picks older than 24 hours as overdue?"),
      row("r4", "Models", "Alert tile", "Keep the alert tile's age in minutes?", { recommendedOption: "no" }),
      row("r5", "Models", "Low-stock list", "Sort the list by days of stock left?"),
      row("r6", "Models", "Door numbering", "Start door numbers at 1 everywhere?", {
        decided: { outcome: "option", label: "Yes", note: "Matches the paper sheet." },
      }),
    ],
  },
  "art-plan": {
    id: "art-plan",
    kind: "plan",
    title: "Label printer plan",
    revision: 4,
    comments: [],
    sections: [
      { id: "s1", heading: "Goal", markdown: "Print dock labels from the pick screen without leaving it." },
      {
        id: "s2",
        heading: "Steps",
        markdown: "1. Add a print action to the pick row.\n2. Send the label to the dock printer.\n3. Show a failed print in the row.",
      },
      { id: "s3", heading: "Risks", markdown: "The office printer uses a different label size." },
    ],
    questions: [
      { id: "q1", text: "Which printer queue do we use first?", options: ["Dock printer", "Office printer"], answer: null },
      { id: "q2", text: "Should a failed print retry on its own?", answer: null },
    ],
  },
  "art-pick": {
    id: "art-pick",
    kind: "options",
    title: "Alert tile design",
    revision: 2,
    comments: [],
    question: "Which design do we build?",
    options: [
      { id: "a", label: "A: one big number", detail: "Easy to read from across the room." },
      { id: "b", label: "B: number with a trend", detail: "Shows if it is getting better." },
      { id: "c", label: "C: list of the worst three", detail: "Needs more room." },
    ],
    picked: null,
  },
});

/** The mock's artifacts as the bridge's reads serve them, for the adapter that will serve the real ones. */
export function createMockArtifactReads(store: () => Record<string, Artifact>) {
  const content = (a: Artifact) => ({
    artifactId: a.id,
    kind: "html",
    revision: a.revision,
    mimeType: "text/html",
    encoding: "utf8",
    content: "",
  });
  const parsed = async (id: string): Promise<ParsedArtifactContent> => {
    const a = store()[id];
    if (!a) throw new Error("This artifact is no longer available.");
    return {
      content: content(a),
      questions:
        a.kind === "plan"
          ? a.questions.map((q) => ({
              id: q.id,
              text: q.text,
              blocking: false,
              status: q.answer ? ("answered" as const) : ("open" as const),
              blocks: null,
            }))
          : [],
      sheet:
        a.kind === "sheet"
          ? {
              title: a.title,
              rows: a.rows.map((r) => ({
                id: r.id,
                title: r.title,
                status: { state: r.decided ? "decided" : "open", date: null },
                recommendation: r.recommendation ?? null,
                question: r.question ?? null,
                optional: false,
                options: r.options.map((o) => ({ id: o.id, label: o.label, detail: o.detail ?? null })),
                recommendedOption: r.recommendedOption ?? null,
              })),
            }
          : null,
      plan:
        a.kind === "plan"
          ? {
              kind: "plan",
              title: a.title,
              summary: a.sections[0]?.markdown ?? "",
              scope: null,
              findings: a.sections.slice(1).map((x) => ({ id: x.id, title: x.heading, text: x.markdown })),
              decisions: null,
              tickets: null,
              contracts: null,
              questions: null,
              blastRadius: null,
              verification: null,
              superseded: null,
            }
          : null,
      options:
        a.kind === "options"
          ? { title: a.title, question: a.question, options: a.options.map((o) => ({ id: o.id, label: o.label, path: `${o.id}.html` })) }
          : null,
    };
  };
  const actor = { kind: "user" as const, deviceId: "mock" };
  return {
    getParsedArtifactContent: parsed,
    getArtifactDrift: async (id: string): Promise<ArtifactDrift> => ({ artifactId: id, commitsSince: 0, since: NOW }),
    watchArtifacts: (_space: string, cb: (s: ArtifactsSnapshot) => void) => {
      const t = setTimeout(
        () =>
          cb({
            spaceId: "northwind",
            revision: 1,
            artifacts: Object.values(store()).map((a) => ({
              id: a.id,
              spaceId: "northwind",
              deviceId: "mock",
              title: a.title,
              kind: a.kind,
              currentRevision: a.revision,
              comments: a.comments.map((c) => ({
                id: c.id,
                anchor: { id: c.anchor },
                quote: c.quote,
                text: c.text,
                status: c.resolved ? ("resolved" as const) : ("open" as const),
                revision: a.revision,
                at: c.at,
                by: actor,
              })),
              ...(a.kind === "options" && a.picked
                ? { picked: { ...a.picked, note: a.picked.note ?? undefined, at: NOW, by: actor, revision: a.revision } }
                : {}),
            })),
          }),
        0,
      );
      return () => clearTimeout(t);
    },
  };
}

/** The mock's artifacts. `window.__mockDrift(id)` makes an artifact change under the open view, to test the refusal. */
export function createMockArtifacts(): ArtifactsApi & { reads: ReturnType<typeof createMockArtifactReads> } {
  const store = seed();
  const wait = () => new Promise((r) => setTimeout(r, 120));
  const get = (id: string) => {
    const a = store[id];
    if (!a) throw new Error("This artifact is no longer available.");
    return a;
  };
  const check = (id: string, revision: number) => {
    const a = get(id);
    if (a.revision !== revision) throw new DriftError(a.kind === "plan" ? "plan" : "sheet");
    return a;
  };
  if (typeof window !== "undefined")
    (window as unknown as { __mockDrift: (id: string) => void }).__mockDrift = (id) => void (get(id).revision += 1);
  return {
    reads: createMockArtifactReads(() => store),
    get: async (id) => {
      await wait();
      return structuredClone(get(id));
    },
    submitSheet: async (id, revision, decisions) => {
      await wait();
      const a = check(id, revision);
      if (a.kind !== "sheet") throw new Error("This is not a decision sheet.");
      if (decisions.some((d) => /^fail/i.test(d.note ?? ""))) throw new Error("Mast could not record those decisions. Try again.");
      for (const d of decisions) {
        const r = a.rows.find((x) => x.id === d.rowId);
        if (!r || r.decided) throw new Error("A row was already decided. Reload it.");
        r.decided = { outcome: d.outcome, label: d.label ?? null, note: d.note ?? null };
      }
      a.revision += 1;
      return { notified: true };
    },
    answerQuestions: async (id, revision, answers) => {
      await wait();
      const a = check(id, revision);
      if (a.kind !== "plan") throw new Error("This is not a plan.");
      if (answers.some((x) => /^fail/i.test(x.answer))) throw new Error("Mast could not record those answers. Try again.");
      for (const x of answers) {
        const q = a.questions.find((y) => y.id === x.questionId);
        if (q) q.answer = x.answer;
      }
      a.revision += 1;
      return { notified: true };
    },
    pickOption: async (id, optionId, label, note) => {
      await wait();
      const a = get(id);
      if (a.kind !== "options") throw new Error("This is not an options page.");
      a.picked = optionId ? { optionId, label, note: note ?? null } : null;
      return { notified: true };
    },
    addComment: async (id, anchor, quote, text) => {
      await wait();
      const a = get(id);
      const c: ArtifactComment = { id: `C-${a.comments.length + 1}`, anchor, quote, text, resolved: false, at: Date.now() };
      a.comments.push(c);
      return c;
    },
    resolveComment: async (id, commentId, resolved) => {
      await wait();
      const c = get(id).comments.find((x) => x.id === commentId);
      if (!c) throw new Error("That comment is gone.");
      c.resolved = resolved;
      return { notified: true };
    },
  };
}
