import { useEffect, useState } from "react";
import { nextApi } from "./engine";
import type { RecoverySnapshot } from "./generated/RecoverySnapshot";

/** Read recovery records only while a recovery surface is visible. */
export function useRecovery(enabled: boolean, revision: number) {
  const [state, setState] = useState<{ revision: number; data: RecoverySnapshot | null; error: string }>({ revision: -1, data: null, error: "" });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void nextApi.recovery().then((data) => { if (active) setState({ revision, data, error: "" }); }, (error: unknown) => { if (active) setState({ revision, data: null, error: (error as Error).message || "Could not load recovery records." }); });
    return () => { active = false; };
  }, [enabled, revision]);
  return { data: state.data, ready: enabled && state.revision === revision, error: state.error };
}
