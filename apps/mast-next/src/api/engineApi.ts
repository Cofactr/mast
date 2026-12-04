import type { SnapshotDelta } from "./contract";
import { engineApi } from "./engine";
import type { MastApi } from "./types";

/** The real bridge, over Terra's transport. It serves the contract only: no workflow definitions, no extras. */
export function createBridgeApi(): MastApi {
  return {
    getSnapshot: () => engineApi.getSnapshot(),
    getVitals: () => engineApi.getVitals(),
    subscribe: (cb: (d: SnapshotDelta) => void) => engineApi.subscribe(cb),
  };
}
