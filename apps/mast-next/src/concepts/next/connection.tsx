import { useBridge } from "../../api/bridge";

const WORDS = { connected: "Connected", reconnecting: "Reconnecting", offline: "Offline" } as const;
/** Quiet connection status, shown only when the app reads a running Mast. */
export function ConnectionNote() {
  const { snapshot } = useBridge();
  const status = snapshot.connection ?? "connected";
  if (import.meta.env.VITE_MAST_API !== "bridge" && !(window as Window & { __TAURI__?: unknown }).__TAURI__) return null;
  return (
    <span className="nx-syn" data-testid="connection" data-status={status} title="Connection to Mast">
      {WORDS[status]}
    </span>
  );
}
