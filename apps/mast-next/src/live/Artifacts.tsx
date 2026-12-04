import { useCallback, useEffect, useMemo, useState } from "react";
import { transport, useBridge } from "../api/bridge";
import {
  DriftError,
  type Artifact,
  type ArtifactsApi,
  type Opt,
  type PlanQuestion,
  type SheetDraft,
  type SheetRow,
} from "../api/artifacts";
import { READ_ONLY_HINT } from "../api/actions";
import { Markdown } from "./Markdown";
import { Comments } from "./Comments";
import { ReadOnlyHint, RunLine, useRun } from "./act";
import "./artifacts.css";

/** Why nothing can be changed: Read-only is on, or the bridge has no write function for it yet. */
const WriteHint = ({ verb, blocked }: { verb: string; blocked: boolean }) =>
  blocked ? (
    <span className="mut mn-hint" data-testid="use-mast-hint">
      Use Mast to {verb} this.
    </span>
  ) : (
    <ReadOnlyHint verb={verb} />
  );
/** What a row can be set to: the recommendation, one of its options, or reject. */
type Choice = { outcome: SheetDraft["outcome"]; optionId?: string; label: string; override: boolean };
const choicesOf = (r: SheetRow): Choice[] => {
  const rec = r.options.find((o) => o.id === r.recommendedOption);
  return [
    ...(rec
      ? [{ outcome: "option" as const, optionId: rec.id, label: `Accept: ${rec.label}`, override: false }]
      : [{ outcome: "decided" as const, label: "Accept", override: false }]),
    ...r.options
      .filter((o) => o.id !== r.recommendedOption)
      .map((o) => ({ outcome: "option" as const, optionId: o.id, label: o.label, override: true })),
    { outcome: "rejected" as const, label: "Reject", override: true },
  ];
};
const same = (a: Choice | undefined, b: Choice) => !!a && a.outcome === b.outcome && a.optionId === b.optionId;

/** The bridge's `stale` refusal reads as the same message the mock gives for a changed sheet or plan. */
/** What to say after a save: the owner chat not being told is mentioned quietly. */
const saved = (r: { notified?: boolean }, text: string) => (r.notified === false ? "Saved; the owner chat wasn’t notified." : text);
const stale = <T,>(p: Promise<T>, kind: "sheet" | "plan") =>
  p.catch((e) => {
    throw (e as { code?: string } | null)?.code === "stale" ? new DriftError(kind) : e;
  });

function useArtifact(id: string, api: ArtifactsApi, spaceId?: string) {
  const [art, setArt] = useState<Artifact | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    setError(false);
    return api.get(id, spaceId).then(setArt, () => setError(true));
  }, [api, id, spaceId]);
  useEffect(() => {
    setArt(null);
    void load();
  }, [load]);
  return { art, error, reload: load };
}

function Sheet({
  art,
  api,
  reload,
  writable,
  blocked,
}: {
  art: Extract<Artifact, { kind: "sheet" }>;
  api: ArtifactsApi;
  reload: () => Promise<void>;
  writable: boolean;
  blocked: boolean;
}) {
  const [draft, setDraft] = useState<Record<string, { choice: Choice; note: string }>>({});
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const run = useRun(5000);
  const open = art.rows.filter((r) => !r.decided);
  const sections = useMemo(() => [...new Set(art.rows.map((r) => r.section))], [art.rows]);
  const drafted = Object.keys(draft).filter((k) => open.some((r) => r.id === k));
  const setChoice = (r: SheetRow, c: Choice) => setDraft((d) => ({ ...d, [r.id]: { choice: c, note: d[r.id]?.note ?? "" } }));
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  /** Apply one choice to every selected row that offers it: "Accept" means each row's own recommendation. */
  const bulk = (kind: "accept" | "reject") => {
    setDraft((d) => {
      const n = { ...d };
      for (const r of open.filter((x) => picked.has(x.id))) {
        const c = choicesOf(r).find((x) => (kind === "accept" ? !x.override : x.outcome === "rejected"));
        if (c) n[r.id] = { choice: c, note: n[r.id]?.note ?? "" };
      }
      return n;
    });
    setPicked(new Set());
  };
  const submit = async () => {
    const decisions: SheetDraft[] = drafted.map((id) => {
      const { choice, note } = draft[id];
      const row = open.find((r) => r.id === id)!;
      return {
        rowId: id,
        outcome: choice.outcome,
        optionId: choice.optionId ?? null,
        label: choice.outcome === "rejected" ? "Reject" : (row.options.find((o) => o.id === choice.optionId)?.label ?? choice.label),
        overrideRecommendation: choice.override,
        note: note.trim() || null,
      };
    });
    const r = await run.go(
      () => stale(api.submitSheet(art.id, art.revision, decisions), "sheet"),
      (w) => saved(w, `Sent ${decisions.length} ${decisions.length === 1 ? "decision" : "decisions"}.`),
    );
    if (r.ok) {
      setDraft({});
      await reload();
    }
  };
  const drifted = run.run.t === "failed" && run.run.text === new DriftError("sheet").message;
  return (
    <div className="mn-sheet" data-testid="sheet" data-revision={art.revision}>
      <p className="mut">
        {open.length} of {art.rows.length} rows need a decision.
      </p>
      {!writable && <WriteHint verb="decide" blocked={blocked} />}
      {writable && picked.size > 0 && (
        <div className="mn-bulk" data-testid="sheet-bulk">
          <b>{picked.size} selected</b>
          <button className="btn sm" data-testid="bulk-accept" onClick={() => bulk("accept")}>
            Accept recommendations
          </button>
          <button className="btn sm" data-testid="bulk-reject" onClick={() => bulk("reject")}>
            Reject
          </button>
          <button className="mn-link" onClick={() => setPicked(new Set())}>
            Clear
          </button>
        </div>
      )}
      {sections.map((sec) => (
        <section key={sec} className="mn-sheet-sec">
          <h4>{sec}</h4>
          {art.rows
            .filter((r) => r.section === sec)
            .map((r) => {
              const d = draft[r.id];
              return (
                <article key={r.id} className={`mn-row${r.decided ? " decided" : ""}`} data-testid={`row-${r.id}`}>
                  <header>
                    {writable && !r.decided && (
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.title}`}
                        data-testid={`select-${r.id}`}
                        checked={picked.has(r.id)}
                        onChange={() => toggle(r.id)}
                      />
                    )}
                    <b>{r.title}</b>
                    {r.decided && (
                      <span className="mut" data-testid={`decided-${r.id}`}>
                        {r.decided.outcome === "rejected" ? "Rejected" : `Decided: ${r.decided.label ?? "accepted"}`}
                        {r.decided.note ? ` · ${r.decided.note}` : ""}
                      </span>
                    )}
                  </header>
                  {r.question && <p>{r.question}</p>}
                  {r.recommendation && !r.decided && <p className="mut">Recommended: {r.recommendation}</p>}
                  {writable && !r.decided && (
                    <>
                      <div className="mn-choices" role="group" aria-label={`Decision for ${r.title}`}>
                        {choicesOf(r).map((c) => (
                          <button
                            key={c.label}
                            className={`btn sm${same(d?.choice, c) ? " primary" : ""}`}
                            aria-pressed={same(d?.choice, c)}
                            data-testid={`choice-${r.id}-${c.outcome === "rejected" ? "reject" : (c.optionId ?? "accept")}`}
                            onClick={() => setChoice(r, c)}
                          >
                            {c.label}
                          </button>
                        ))}
                      </div>
                      {d && (
                        <input
                          className="mn-note"
                          aria-label={`Note for ${r.title}`}
                          placeholder="A note (optional)"
                          data-testid={`note-${r.id}`}
                          value={d.note}
                          onChange={(e) => setDraft({ ...draft, [r.id]: { ...d, note: e.target.value } })}
                        />
                      )}
                    </>
                  )}
                  <Comments
                    api={api}
                    artifactId={art.id}
                    anchor={r.id}
                    quote={r.title}
                    comments={art.comments}
                    writable={writable}
                    onChange={() => void reload()}
                  />
                </article>
              );
            })}
        </section>
      ))}
      {writable && open.length > 0 && (
        <div className="mn-sheet-foot">
          <button
            className="btn primary"
            data-testid="sheet-submit"
            disabled={drafted.length === 0 || run.run.t === "sending"}
            onClick={() => void submit()}
          >
            Submit {drafted.length > 0 ? `${drafted.length} ${drafted.length === 1 ? "decision" : "decisions"}` : "decisions"}
          </button>
          <RunLine run={run.run} testid="sheet-status" sending="Sending…" />
          {drifted && (
            <button className="btn sm" data-testid="sheet-reload" onClick={() => void reload().then(() => run.reset())}>
              Reload
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Plan({
  art,
  api,
  reload,
  writable,
  blocked,
}: {
  art: Extract<Artifact, { kind: "plan" }>;
  api: ArtifactsApi;
  reload: () => Promise<void>;
  writable: boolean;
  blocked: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const run = useRun(5000);
  const open = art.questions.filter((q) => !q.answer);
  const ready = open.filter((q) => answers[q.id]?.trim());
  const set = (q: PlanQuestion, v: string) => setAnswers((a) => ({ ...a, [q.id]: v }));
  const submit = async () => {
    const r = await run.go(
      () =>
        api.answerQuestions(
          art.id,
          art.revision,
          ready.map((q) => ({ questionId: q.id, answer: answers[q.id].trim() })),
        ),
      (w) => saved(w, `Sent ${ready.length} ${ready.length === 1 ? "answer" : "answers"}.`),
    );
    if (r.ok) {
      setAnswers({});
      await reload();
    }
  };
  const drifted = run.run.t === "failed" && run.run.text === new DriftError("plan").message;
  return (
    <div className="mn-plan" data-testid="plan" data-revision={art.revision}>
      {art.sections.map((s) => (
        <section key={s.id} data-testid={`plan-section-${s.id}`}>
          <h4>{s.heading}</h4>
          <Markdown text={s.markdown} />
          <Comments
            api={api}
            artifactId={art.id}
            anchor={s.id}
            quote={s.heading}
            comments={art.comments}
            writable={writable}
            onChange={() => void reload()}
          />
        </section>
      ))}
      {art.questions.length > 0 && (
        <section className="mn-plan-q">
          <h4>Questions</h4>
          {!writable && open.length > 0 && <WriteHint verb="answer" blocked={blocked} />}
          {art.questions.map((q) => (
            <article key={q.id} className="mn-row" data-testid={`question-${q.id}`}>
              <p>
                <b>{q.text}</b>
              </p>
              {q.answer ? (
                <p className="mut" data-testid={`answer-${q.id}`}>
                  Answered: {q.answer}
                </p>
              ) : (
                writable && (
                  <>
                    <div className="mn-choices" role="group" aria-label={q.text}>
                      {(q.options ?? []).map((o) => (
                        <button
                          key={o}
                          className={`btn sm${answers[q.id] === o ? " primary" : ""}`}
                          aria-pressed={answers[q.id] === o}
                          data-testid={`qopt-${q.id}-${o}`}
                          onClick={() => set(q, o)}
                        >
                          {o}
                        </button>
                      ))}
                    </div>
                    <input
                      className="mn-note"
                      aria-label={`Your answer to: ${q.text}`}
                      placeholder={q.options?.length ? "Or your own answer" : "Your answer"}
                      data-testid={`qtext-${q.id}`}
                      value={answers[q.id] ?? ""}
                      onChange={(e) => set(q, e.target.value)}
                    />
                  </>
                )
              )}
              <Comments
                api={api}
                artifactId={art.id}
                anchor={q.id}
                quote={q.text}
                comments={art.comments}
                writable={writable}
                onChange={() => void reload()}
              />
            </article>
          ))}
          {writable && open.length > 0 && (
            <div className="mn-sheet-foot">
              <button
                className="btn primary"
                data-testid="plan-submit"
                disabled={ready.length === 0 || run.run.t === "sending"}
                onClick={() => void submit()}
              >
                Send {ready.length > 0 ? `${ready.length} ${ready.length === 1 ? "answer" : "answers"}` : "answers"}
              </button>
              <RunLine run={run.run} testid="plan-status" sending="Sending…" />
              {drifted && (
                <button className="btn sm" data-testid="plan-reload" onClick={() => void reload().then(() => run.reset())}>
                  Reload
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Options({
  art,
  api,
  reload,
  writable,
  blocked,
}: {
  art: Extract<Artifact, { kind: "options" }>;
  api: ArtifactsApi;
  reload: () => Promise<void>;
  writable: boolean;
  blocked: boolean;
}) {
  const run = useRun(4000);
  const pick = async (o: Opt | null) => {
    const r = await run.go(
      () => api.pickOption(art.id, o?.id ?? null, o?.label ?? ""),
      (w) => saved(w, o ? "Picked." : "Pick cleared."),
    );
    if (r.ok) await reload();
  };
  return (
    <div className="mn-options" data-testid="options-page">
      <p>
        <b>{art.question}</b>
      </p>
      {!writable && <WriteHint verb="pick" blocked={blocked} />}
      {art.options.map((o) => (
        <article key={o.id} className={`mn-row${art.picked?.optionId === o.id ? " picked" : ""}`} data-testid={`option-row-${o.id}`}>
          <header>
            <b>{o.label}</b>
            {art.picked?.optionId === o.id && <span className="mut">Your pick</span>}
          </header>
          {o.detail && <p className="mut">{o.detail}</p>}
          {writable && (
            <button
              className="btn sm"
              data-testid={`pick-${o.id}`}
              disabled={run.run.t === "sending"}
              onClick={() => void pick(art.picked?.optionId === o.id ? null : o)}
            >
              {art.picked?.optionId === o.id ? "Clear pick" : "Pick"}
            </button>
          )}
        </article>
      ))}
      <RunLine run={run.run} testid="pick-status" sending="Saving…" />
      <Comments
        api={api}
        artifactId={art.id}
        anchor="page"
        quote={art.title}
        comments={art.comments}
        writable={writable}
        onChange={() => void reload()}
      />
    </div>
  );
}

/** A sheet, plan or options page, read and answered in place when the bridge serves artifacts. */
export function ArtifactView({ id, label, api, spaceId }: { id: string; label: string; api: ArtifactsApi; spaceId?: string }) {
  const { snapshot } = useBridge();
  const { art, error, reload } = useArtifact(id, api, spaceId);
  // a bridge without write functions shows content and comments, and says Use Mast for the rest
  const writable = !snapshot.readOnly && api.canWrite !== false;
  const blocked = !snapshot.readOnly && api.canWrite === false;
  return (
    <section className="mn-evs mn-artifact" data-testid="linked-artifact" data-kind={art?.kind}>
      <h3>{art?.title ?? label}</h3>
      {error ? (
        <p>Artifact content is unavailable.</p>
      ) : !art ? (
        <p>Loading artifact…</p>
      ) : art.kind === "sheet" ? (
        <Sheet art={art} api={api} reload={reload} writable={writable} blocked={blocked} />
      ) : art.kind === "plan" ? (
        <Plan art={art} api={api} reload={reload} writable={writable} blocked={blocked} />
      ) : art.kind === "options" ? (
        <Options art={art} api={api} reload={reload} writable={writable} blocked={blocked} />
      ) : art.markdown ? (
        <Markdown text={art.markdown} />
      ) : art.text ? (
        <pre>{art.text}</pre>
      ) : (
        <p>Open this artifact in Mast.</p>
      )}
    </section>
  );
}
export const artifactsApi = () => transport.api?.artifacts ?? null;
export { READ_ONLY_HINT };
