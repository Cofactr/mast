import { setProjectItems } from "../concepts/next/proj/sim";
import { wf } from "../concepts/next/wf/store";
import { store } from "../world";
import { bridge, transport } from "./bridge";
import type { Snapshot } from "./contract";
import { SnapshotStream } from "./stream";
import { toViewModel } from "./fromContract";
import type { Extras, MastApi, ViewModel } from "./types";

/** Put a model into the stores the UI reads. */
export function hydrate(model: ViewModel) {
  setProjectItems(model.items);
  wf.hydrate(model.workflows);
  store.restore(model.world);
  bridge.set({ snapshot: model.snapshot, vitals: model.vitals, hasWorkflows: model.hasWorkflows });
}

/** Read the first model, then keep the stores up to date. Resolves once the UI can render. */
export async function connect(api: MastApi): Promise<() => void> {
  transport.api = api;
  const extras: Extras | null = (await api.getExtras?.()) ?? null;
  const load = async (snapshot?: Snapshot) => {
    try {
      hydrate(toViewModel(snapshot ?? (await api.getSnapshot()), await api.getVitals(), extras));
    } catch {
      const { snapshot: last, ...rest } = bridge.get();
      bridge.set({ ...rest, snapshot: { ...last, connection: "offline" } });
    }
  };
  await load();
  const stream = new SnapshotStream();
  let stop = () => {};
  const start = () => {
    stop();
    stop = api.subscribe((msg) => {
      const next = stream.apply(msg);
      if (next === "gap") start();
      else void load(next);
    });
  };
  start();
  // vitals change without a snapshot update, so refresh them against the snapshot already held
  const poll = setInterval(() => void load(bridge.get().snapshot), 10_000);
  return () => {
    stop();
    clearInterval(poll);
  };
}
