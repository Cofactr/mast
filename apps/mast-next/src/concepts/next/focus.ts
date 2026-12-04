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

/** "Put focus on a card of the Inbox list": T, a click on the Inbox tab, and Esc from evidence ask; the matching list focuses the card. */
let nav: { n: number; variant: "tab" | "panel"; id: string | null; at: number } | null = null;
const navSubs = new Set<() => void>();
/** Where Esc from an evidence view goes back to: the tab and card you opened it from. */
export const returnTo: { tab: string; id: string; variant: "tab" | "panel" } | { tab: null; id: null; variant: "tab" } = {
  tab: null,
  id: null,
  variant: "tab",
};
export const inboxNav = {
  request(variant: "tab" | "panel", id: string | null = null) {
    nav = { n: (nav?.n ?? 0) + 1, variant, id, at: Date.now() };
    navSubs.forEach((f) => f());
  },
  rememberReturn(tab: string, id: string, variant: "tab" | "panel") {
    Object.assign(returnTo, { tab, id, variant });
  },
  clearReturn() {
    Object.assign(returnTo, { tab: null, id: null, variant: "tab" });
  },
};
export const useNavReq = () =>
  useSyncExternalStore(
    (f) => {
      navSubs.add(f);
      return () => {
        navSubs.delete(f);
      };
    },
    () => nav,
  );
