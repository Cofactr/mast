import { useEffect, useRef, useState } from "react";
import { useBridge } from "../api/bridge";
import { domainActions, useDomain } from "../api/domain";
import { DecideLink, mastLink, verbFor } from "../decide";
import "./live.css";

type Phase = { t: "idle" } | { t: "sending" } | { t: "confirm"; option: string } | { t: "error"; message: string };
const CONFIRM_MS = 5000;

/**
 * With read-only on: "Decide in Mast". With it off: the ask's options as buttons, the first solid, with Decide in Mast as a secondary
 * link. The first press of a destructive ask asks for the same press again; failures show inline. The ask is the domain's.
 */
export function DecisionActions({
  askId,
  linkClass = "btn sm primary",
  linkTestId,
  focused = true,
}: {
  askId: string;
  linkClass?: string;
  linkTestId?: string;
  /** Only the focused card shows its primary action in black. */
  focused?: boolean;
}) {
  const { snapshot } = useBridge();
  const dom = useDomain();
  const own = dom.standIn.decisions.find((x) => x.id === askId);
  const d = own && { id: own.id, options: own.options.map((o) => ({ id: o.key, label: o.label, detail: null as string | null })) };
  const [phase, setPhase] = useState<Phase>({ t: "idle" });
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  if (snapshot.readOnly || !d || d.options.length === 0)
    return <DecideLink askId={askId} className={linkClass} testid={linkTestId} full={linkClass.includes("primary")} />;
  const withNote = d.options.some((o) => o.id === "answered");
  const press = async (optionId: string) => {
    if (timer.current) clearTimeout(timer.current);
    setPhase({ t: "sending" });
    try {
      const r = await domainActions().resolveDecision(askId, optionId, "you");
      if (r.status === "confirmationRequired") {
        setPhase({ t: "confirm", option: optionId });
        timer.current = setTimeout(() => setPhase({ t: "idle" }), CONFIRM_MS);
        return;
      }
      // the ask's update arrives from the store: nothing is kept here
      setPhase({ t: "idle" });
    } catch (e) {
      const message = (e as { message?: unknown } | null)?.message;
      setPhase({ t: "error", message: typeof message === "string" && message ? message : "Mast could not take that." });
    }
  };
  if (phase.t === "sending")
    return (
      <span className="mut" data-testid={`sending-${askId}`}>
        Sending…
      </span>
    );
  return (
    <div className="mn-dactions" data-testid={`actions-${askId}`} onClick={(e) => e.stopPropagation()}>
      {withNote && (
        <input className="mn-note" aria-label="Note" placeholder="Your answer" value={note} onChange={(e) => setNote(e.target.value)} />
      )}
      <div className="mn-dactions-row">
        {d.options.map((o, i) => (
          <button
            key={o.id}
            className={`btn sm${i === 0 && focused ? " primary" : ""}`}
            data-testid={`option-${askId}-${o.id}`}
            title={o.detail ?? undefined}
            disabled={o.id === "answered" && !note.trim()}
            onClick={() => void press(o.id)}
          >
            {phase.t === "confirm" && phase.option === o.id ? "Press again to confirm" : o.label}
          </button>
        ))}
        <a className="mn-link" href={mastLink(askId) ?? undefined} data-testid={`decide-${askId}`}>
          {verbFor(askId)} in Mast
        </a>
      </div>
      {phase.t === "error" && (
        <span className="mut mn-dactions-error" data-testid={`error-${askId}`}>
          {phase.message}
        </span>
      )}
    </div>
  );
}
