import { useBridge } from "../../api/bridge";

const WORDS = { reconnecting: "Reconnecting…", offline: "Offline · showing last data" } as const;
/** Quiet connection status: nothing while connected. */
export function ConnectionNote() {
  const { snapshot } = useBridge();
  const status = snapshot.connection ?? "connected";
  if (status === "connected") return null;
  return (
    <span className="mn-syn" data-testid="connection" data-status={status} title="Connection to Mast">
      {WORDS[status]}
    </span>
  );
}
