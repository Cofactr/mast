import { useSyncExternalStore } from "react";
/** "Open this decision in the inbox": views ask, both inbox instances (panel and tab) select and expand the item. */
let req: { id: string; n: number } | null = null;
const subs = new Set<() => void>();
export const inboxFocus = {
  request(id: string) {
    req = { id, n: (req?.n ?? 0) + 1 };
    subs.forEach((f) => f());
  },
};
export const useFocusReq = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => req,
  );
