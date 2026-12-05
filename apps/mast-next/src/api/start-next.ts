import { bridge, transport } from "./bridge";
import { setDomainStore } from "./domain";
import { createNextDomain } from "./domain-next";
import { wf } from "../concepts/next/wf/store";
import { nextActions } from "./next-actions";
import { queueFromBridge } from "./queue-bridge";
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
    getVitals: () => nextApi.vitals(),
    // the queue, read only for now
    queue: queueFromBridge({ watchQueue: (c, cb) => nextApi.watchQueue(c, cb, () => {}), mutateQueue: (i) => nextApi.mutateQueue(i) }),
    // what the store backs today; the rest of the acting UI says it is not available yet
    actions: nextActions(
      (c) => nextApi.command(c),
      () => domain.get().core,
      {
        projectWorkflow: (id) => nextApi.projectWorkflow(id),
        listHarnesses: () => nextApi.listHarnesses(),
        listModels: (h) => nextApi.listModels(h),
        interruptedRuns: () => nextApi.interruptedRuns(),
      },
    ),
    setReadOnly: async (next) => {
      await nextApi.setReadOnly(next);
      show({ readOnly: next }, bridge.get().vitals);
    },
  };
  transport.api = api;
  await domain.start();
  // the workflow views (Graph, Tree, Form, Prose) read the editor's store: keep it in step with the store's workflows
  const seedWorkflows = () => wf.hydrate(domain.get().standIn.workflows);
  seedWorkflows();
  domain.subscribe(seedWorkflows);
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
