import { bridge, transport } from "./bridge";
import { setDomainStore } from "./domain";
import { createNextDomain } from "./domain-next";
import { nextActions } from "./next-actions";
import { nextApi } from "./engine";
import type { MastApi } from "./types";

/**
 * Start Mast Next on its own store: the domain comes from the global and project snapshots, read-only state and vitals from the bridge.
 * The walkthrough and the mock bridge are not involved. Resolves once the first snapshots are in.
 */
export async function startNext(): Promise<void> {
  const domain = createNextDomain(nextApi);
  setDomainStore(domain);
  const base = bridge.get();
  const [readOnly, vitals] = await Promise.all([nextApi.readOnly(), nextApi.vitals()]);
  const show = (patch: Partial<typeof base.snapshot>, v = vitals) =>
    bridge.set({ ...bridge.get(), snapshot: { ...bridge.get().snapshot, ...patch }, vitals: v, hasWorkflows: true });
  show({ connection: "connected", ready: false, readOnly });
  // the actions that exist so far; the rest say Use Mast
  const api: MastApi = {
    getSnapshot: async () => bridge.get().snapshot,
    getVitals: () => nextApi.vitals(),
    subscribe: () => () => {},
    // what the store backs today; the rest of the acting UI says it is not available yet
    actions: nextActions(
      (c) => nextApi.command(c),
      () => domain.get().core,
    ),
    setReadOnly: async (next) => {
      await nextApi.setReadOnly(next);
      show({ readOnly: next }, bridge.get().vitals);
    },
  };
  transport.api = api;
  await domain.start();
  show({ ready: true });
  setInterval(
    () =>
      void nextApi.vitals().then(
        (v) => show({}, v),
        () => {},
      ),
    5000,
  );
}
