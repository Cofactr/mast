import { useActions } from "../api/actions";
import { ActionUnavailable, RunLine, useRun } from "./act";
import "./act.css";

/** A turn that ended in an error: what went wrong, and Retry on the latest one. Mast says so when the turn can no longer be retried. */
export function TurnError({ chatId, entryId, message, latest }: { chatId?: string; entryId?: string; message: string; latest: boolean }) {
  const { api } = useActions();
  const run = useRun(4000);
  const canAsk = latest && chatId && entryId;
  return (
    <div className="mn-turn-error" role="group" aria-label="The turn failed" data-testid="turn-error">
      <p>{message}</p>
      {/* kept outside the button so the answer stays after a retry makes this no longer the latest turn */}
      <RunLine run={run.run} testid="retry-status" sending="Retrying…" />
      {canAsk &&
        (!api ? (
          <ActionUnavailable verb="retry" />
        ) : (
          <div className="mn-composer-row">
            <button
              className="btn sm"
              data-testid="retry-turn"
              disabled={run.run.t === "sending"}
              onClick={() =>
                void run
                  .go(
                    () => api.retryTurn(chatId, entryId),
                    (r) => (r.retried ? "Retrying." : "Mast can’t retry this turn."),
                  )
                  .then((r) => r.ok && !r.value.retried && void 0)
              }
            >
              Retry
            </button>
          </div>
        ))}
    </div>
  );
}
