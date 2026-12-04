import { useEffect, useSyncExternalStore } from "react";
import { readActions, useActions, type InterruptedRun } from "../api/actions";
import { useBridge } from "../api/bridge";
import { tabs } from "../concepts/next/tabs";
import { ReadOnlyHint, RunLine, useRun } from "./act";
import { ago } from "./time";
import "./act.css";

/** Interrupted runs are listed by the bridge, not carried in the snapshot, so they are read here and again after Resume or Dismiss. */
let runs: InterruptedRun[] = [];
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
export async function refreshInterrupted() {
  try {
    runs = (await readActions()?.interruptedRuns()) ?? [];
  } catch {
    runs = [];
  }
  subs.forEach((f) => f());
}
export function useInterrupted(): InterruptedRun[] {
  useEffect(() => {
    void refreshInterrupted();
    timer ??= setInterval(() => void refreshInterrupted(), 30_000);
    return () => {
      if (subs.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => runs,
  );
}
const WHY: Record<InterruptedRun["outcome"], string> = {
  resumed: "Mast resumed this after a restart.",
  exhausted: "A restart cut this run off and Mast ran out of resume attempts.",
  stale: "A restart cut this run off a while ago.",
};

/** Resume and Dismiss for one interrupted run. Read-only says why they are not there. */
export function RunActions({ run }: { run: InterruptedRun }) {
  const { api, readOnly } = useActions();
  const res = useRun(4000);
  if (readOnly || !api) return <ReadOnlyHint verb="resume" />;
  return (
    <span className="mn-composer-row">
      {run.outcome !== "resumed" && (
        <button
          className="btn sm"
          data-testid={`resume-${run.chatId}`}
          disabled={res.run.t === "sending"}
          onClick={() =>
            void res
              .go(
                () => api.resumeRun(run.chatId),
                (r) => (r.resumed ? "Resumed." : "Mast can’t resume this run."),
              )
              .then((r) => r.ok && r.value.resumed && void refreshInterrupted())
          }
        >
          Resume
        </button>
      )}
      <button
        className="btn sm"
        data-testid={`dismiss-${run.chatId}`}
        disabled={res.run.t === "sending"}
        onClick={() => void res.go(() => api.dismissRun(run.chatId), "Dismissed.").then((r) => r.ok && void refreshInterrupted())}
      >
        Dismiss
      </button>
      <RunLine run={res.run} testid={`run-status-${run.chatId}`} sending="Working…" />
    </span>
  );
}

/** One line in a chat's header area when that chat was cut off. */
export function InterruptedNote({ chatId }: { chatId: string }) {
  const run = useInterrupted().find((r) => r.chatId === chatId);
  if (!run) return null;
  return (
    <div className="mn-interrupted" data-testid="interrupted-note">
      <span>{WHY[run.outcome]}</span>
      <RunActions run={run} />
    </div>
  );
}

/** The inbox's list of cut-off runs, above the decisions. */
export function InterruptedList() {
  const list = useInterrupted();
  const { snapshot } = useBridge();
  const shown = list.filter((r) => snapshot.chats.some((c) => c.id === r.chatId));
  if (!shown.length) return null;
  return (
    <section className="mn-interrupted-list" data-testid="interrupted-list" aria-label="Interrupted runs">
      <h3>
        Interrupted runs <small>{shown.length}</small>
      </h3>
      {shown.map((r) => {
        const c = snapshot.chats.find((x) => x.id === r.chatId)!;
        return (
          <div key={r.chatId} className="mn-interrupted" data-testid={`interrupted-${r.chatId}`}>
            <button className="mn-link" onClick={() => tabs.open(`chat:${r.chatId}`)}>
              {c.displayTitle || c.title}
            </button>
            <span className="mut">
              {WHY[r.outcome]} {ago(r.interruptedAtMs)}
            </span>
            <RunActions run={r} />
          </div>
        );
      })}
    </section>
  );
}
