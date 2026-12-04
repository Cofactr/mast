const KEY = "mast-next-last-visit";
const read = () => {
  try {
    return Number(localStorage.getItem(KEY)) || 0;
  } catch {
    return 0;
  }
};
/** When you were last here, as of this load. On a first visit nothing counts as new. */
export const since = read() || Date.now();
const stamp = () => {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
};
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", stamp);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && stamp());
}
