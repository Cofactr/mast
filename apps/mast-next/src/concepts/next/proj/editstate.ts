import { useSyncExternalStore } from "react";
/** Whether the project graph is being edited. A small store, so the walkthrough can switch it on. */
let on = false;
const subs = new Set<() => void>();
export const hubEdit = {
  use: () =>
    useSyncExternalStore(
      (f) => {
        subs.add(f);
        return () => {
          subs.delete(f);
        };
      },
      () => on,
    ),
  get: () => on,
  set(v: boolean) {
    on = v;
    subs.forEach((f) => f());
  },
};
