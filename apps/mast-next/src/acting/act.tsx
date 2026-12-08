import { useCallback, useEffect, useRef, useState } from "react";

/** The line shown in place of an action this view has no way to do. */
export function ActionUnavailable({ verb = "act" }: { verb?: string }) {
  return (
    <span className="mut mn-hint" data-testid="action-unavailable">
      {verb === "act" ? "Not available here." : `Can’t ${verb} from here.`}
    </span>
  );
}
/** A failed write, in plain words. */
export function FailLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert">{(error as { message?: string })?.message || String(error)}</p>;
}

export type Run = { t: "idle" } | { t: "sending" } | { t: "done"; text: string } | { t: "failed"; text: string };
/** One action's feedback, inline: sending, then done or failed in plain words. Done fades back to idle. */
export function useRun(doneMs = 4000) {
  const [run, setRun] = useState<Run>({ t: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const go = useCallback(
    async <T,>(fn: () => Promise<T>, done: string | ((r: T) => string)): Promise<{ ok: true; value: T } | { ok: false }> => {
      if (timer.current) clearTimeout(timer.current);
      setRun({ t: "sending" });
      try {
        const r = await fn();
        setRun({ t: "done", text: typeof done === "function" ? done(r) : done });
        timer.current = setTimeout(() => setRun({ t: "idle" }), doneMs);
        return { ok: true, value: r };
      } catch (e) {
        // the bridge rejects with { code, message } as well as Error
        const { message, code } = (e ?? {}) as { message?: unknown; code?: unknown };
        const text =
          code === "unknown"
              ? "Mast couldn’t confirm this saved. Check and try again."
              : typeof message === "string" && message
                ? message
                : "Mast could not do that. Try again.";
        setRun({ t: "failed", text });
        return { ok: false };
      }
    },
    [doneMs],
  );
  return { run, go, reset: () => setRun({ t: "idle" }) };
}

/** The line that shows an action's feedback. */
export function RunLine({ run, sending = "Sending…", testid }: { run: Run; sending?: string; testid: string }) {
  if (run.t === "idle") return null;
  return (
    <span className={`mn-runline ${run.t}`} role={run.t === "failed" ? "alert" : "status"} data-testid={testid} data-state={run.t}>
      {run.t === "sending" ? sending : run.text}
    </span>
  );
}

/** A destructive action: the first press asks, the second within five seconds does it. */
export function useTwoPress(ms = 5000) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return {
    armed,
    press(action: () => void) {
      if (armed) {
        if (timer.current) clearTimeout(timer.current);
        setArmed(false);
        action();
        return;
      }
      setArmed(true);
      timer.current = setTimeout(() => setArmed(false), ms);
    },
    disarm: () => setArmed(false),
  };
}
