import { bridge, transport } from "./bridge";
import { setDomainStore } from "./domain";
import { createNextDomain } from "./domain-next";
import { wf } from "../concepts/next/wf/store";
import { nextActions } from "./next-actions";
import { queueFromBridge } from "./queue-bridge";
import { nextApi } from "./engine";
import type { MastApi } from "./types";

/**
 * Start Mast Next on its own store: the domain comes from the global and project snapshots, vitals from the bridge.
 * The walkthrough and the mock bridge are not involved. Resolves once the first snapshots are in.
 */
export async function startNext(): Promise<void> {
  const domain = createNextDomain(nextApi);
  setDomainStore(domain);
  const base = bridge.get();
  performance.mark("startup-vitals-sent");
  const vitals = await nextApi.vitals();
  performance.mark("startup-vitals-received");
  const show = (patch: Partial<typeof base.snapshot>, v = vitals) =>
    bridge.set({ ...bridge.get(), snapshot: { ...bridge.get().snapshot, ...patch }, vitals: v, hasWorkflows: true });
  show({ connection: "connected", ready: false });
  // the actions that exist so far; the rest say Use Mast
  const api: MastApi = {
    getVitals: () => nextApi.vitals(),
    // the queue
    queue: queueFromBridge({ watchQueue: (c, cb) => nextApi.watchQueue(c, cb, () => {}), mutateQueue: (i) => nextApi.mutateQueue(i), editQueue: (i) => nextApi.editQueue(i) }),
    // what the store backs today; the rest of the acting UI says it is not available yet
    actions: nextActions(
      (c) => nextApi.command(c),
      () => domain.get().core,
      {
        projectWorkflow: (id) => nextApi.projectWorkflow(id),
        watchProject: (id, callback) => nextApi.watchProject(id, callback),
        subscribeCore: (callback) => domain.subscribe(callback),
        listHarnesses: () => nextApi.listHarnesses(),
        listModels: (h) => nextApi.listModels(h),
        interruptedRuns: () => nextApi.interruptedRuns(),
      },
    ),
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
