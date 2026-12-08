import { useCallback, useEffect, useRef, useState } from "react";
import { READ_ONLY_HINT } from "../api/actions";
import { transport, useBridge } from "../api/bridge";

/** Turn Read-only off from wherever it is in the way. The same switch as the Layers menu; Mast Next answers when it accepts. */
export function useTurnOffReadOnly() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const off = useCallback(() => {
    const set = transport.api?.setReadOnly;
    if (!set) return;
    setPending(true);
    setFailed(false);
    set(false).then(
      () => setPending(false),
      () => {
        setPending(false);
        setFailed(true);
      },
    );
  }, []);
  return { off, pending, failed };
}
/** "Turn off read-only", inline, where an action is blocked by it. */
export function TurnOffReadOnly({ testid = "turn-off-read-only" }: { testid?: string }) {
  const { off, pending, failed } = useTurnOffReadOnly();
  if (!transport.api?.setReadOnly) return null;
  return (
    <>
      <button type="button" className="btn sm mn-ro-off" data-testid={testid} disabled={pending} onClick={off}>
        {pending ? "Turning off…" : "Turn off read-only"}
      </button>
      {failed && (
        <span className="mut mn-hint" role="alert">
          {" "}
          Couldn’t change it.
        </span>
      )}
    </>
  );
}
export const useReadOnlyState = () => useBridge().snapshot.readOnly;
/** True when a failed write was refused because Read-only is on. */
export const isReadOnlyError = (e: unknown) => (e as { code?: unknown } | null)?.code === "readOnly";
export const READ_ONLY_FAILED = "Mast Next is read-only.";

/** The line shown in place of an action while Read-only is on, with the switch beside it. */
export function ReadOnlyHint({ verb = "act" }: { verb?: string }) {
  return (
    <span className="mut mn-hint" data-testid="read-only-hint">
      {verb === "act" ? READ_ONLY_HINT : READ_ONLY_HINT.replace("act here", `${verb} here`)} <TurnOffReadOnly />
    </span>
  );
}
/** Shown at the top of a form that writes, before anything is submitted. */
export function ReadOnlyNotice({ doing }: { doing: string }) {
  const on = useReadOnlyState();
  if (!on) return null;
  return (
    <p className="mn-ro-notice" role="status" data-testid="read-only-notice">
      Mast Next is read-only, so it can’t {doing}. <TurnOffReadOnly />
    </p>
  );
}
/** A failed write: the plain line, and the switch when the cause was Read-only. */
export function FailLine({ error }: { error: unknown }) {
  if (!error) return null;
  if (isReadOnlyError(error))
    return (
      <p role="alert" data-testid="read-only-failed">
        {READ_ONLY_FAILED} <TurnOffReadOnly testid="turn-off-read-only-failed" />
      </p>
    );
  return <p role="alert">{(error as { message?: string })?.message || String(error)}</p>;
}

export type Run = { t: "idle" } | { t: "sending" } | { t: "done"; text: string } | { t: "failed"; text: string; readOnly?: boolean };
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
          code === "readOnly"
            ? READ_ONLY_FAILED
            : code === "unknown"
              ? "Mast couldn’t confirm this saved. Check and try again."
              : typeof message === "string" && message
                ? message
                : "Mast could not do that. Try again.";
        setRun({ t: "failed", text, readOnly: code === "readOnly" });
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
      {run.t === "failed" && run.readOnly && (
        <>
          {" "}
          <TurnOffReadOnly testid={`${testid}-turn-off-read-only`} />
        </>
      )}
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
