import { useBridge } from "../../api/bridge";

const WORDS = { connected: "Connected", reconnecting: "Reconnecting", offline: "Offline" } as const;
/** Quiet connection status, shown only when the app reads a running Mast. */
export function ConnectionNote() {
  const { snapshot } = useBridge();
  if (import.meta.env.VITE_MAST_API !== "bridge") return null;
  return (
    <span className="nx-syn" data-testid="connection" data-status={snapshot.connection} title="Connection to Mast">
      {WORDS[snapshot.connection]}
    </span>
  );
}
