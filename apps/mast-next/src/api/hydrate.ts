import { setProjectItems } from "../concepts/next/proj/sim";
import { wf } from "../concepts/next/wf/store";
import { store } from "../world";
import type { MastApi, ViewModel } from "./types";

/** Put a model from the API into the stores the UI reads. */
export function hydrate(model: ViewModel) {
  setProjectItems(model.items);
  wf.hydrate(model.workflows);
  store.restore(model.world);
}

/** Read the first model, then keep the stores up to date. Resolves once the UI can render. */
export async function connect(api: MastApi): Promise<() => void> {
  hydrate(await api.readModel());
  return api.subscribe(hydrate);
}
