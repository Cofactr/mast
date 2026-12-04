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
/** Remember now as the time you last left the Inbox. */
export const stamp = () => {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
};
