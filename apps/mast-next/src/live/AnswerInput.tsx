import { useState } from "react";
import { useActions } from "../api/actions";
import { ReadOnlyHint, RunLine, useRun } from "./act";
import type { InputQuestion, OpenInput } from "./transcript";
import "./act.css";

/** The agent's open prompt, at the end of the transcript: its questions with their options, and Answer. Read-only says why it can't. */
export function AnswerInput({ chatId, input, onSent }: { chatId: string; input: OpenInput; onSent?: () => void }) {
  const { api, readOnly } = useActions();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const run = useRun(3000);
  const labelsOf = (q: InputQuestion) => [...(picked[q.id] ?? []), ...(typed[q.id]?.trim() ? [typed[q.id].trim()] : [])];
  const ready = input.questions.every((q) => labelsOf(q).length > 0);
  const toggle = (q: InputQuestion, o: string) =>
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      return { ...p, [q.id]: q.multiSelect ? (cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]) : [o] };
    });
  return (
    <form
      className="mn-input"
      data-testid="agent-input"
      onSubmit={(e) => {
        e.preventDefault();
        if (!api || !ready) return;
        void run
          .go(
            () =>
              api.answerInput(
                chatId,
                input.requestId,
                input.questions.map((q) => ({ questionId: q.id, labels: labelsOf(q) })),
              ),
            "Answer sent.",
          )
          .then((r) => r.ok && onSent?.());
      }}
    >
      {input.questions.map((q) => (
        <fieldset key={q.id}>
          <legend>
            {q.header && <small>{q.header}</small>} {q.question}
          </legend>
          {(q.options ?? []).map((o) => (
            <label key={o} className="mn-input-opt">
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={q.id}
                disabled={!api}
                checked={(picked[q.id] ?? []).includes(o)}
                onChange={() => toggle(q, o)}
              />
              {o}
            </label>
          ))}
          {(q.allowCustom || !q.options?.length) && (
            <input
              className="mn-note"
              aria-label={`Your own answer to: ${q.question}`}
              placeholder={q.options?.length ? "Or your own answer" : "Your answer"}
              disabled={!api}
              value={typed[q.id] ?? ""}
              onChange={(e) => setTyped({ ...typed, [q.id]: e.target.value })}
            />
          )}
        </fieldset>
      ))}
      <div className="mn-composer-row">
        {readOnly || !api ? (
          <ReadOnlyHint verb="answer" />
        ) : (
          <button className="btn sm primary" data-testid="answer-submit" disabled={!ready || run.run.t === "sending"}>
            Answer
          </button>
        )}
        <RunLine run={run.run} testid="answer-status" />
      </div>
    </form>
  );
}
