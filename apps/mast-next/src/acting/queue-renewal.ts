/** One renewal timer per active editor; stop after the first failure. */
export function startQueueRenewal(renew: () => Promise<void>, failed: () => void, schedule = setInterval, cancel = clearInterval) {
  let active = true;
  let pending = false;
  const timer = schedule(() => {
    if (pending || !active) return;
    pending = true;
    void renew().catch(() => {
      if (active) { active = false; cancel(timer); failed(); }
    }).finally(() => { pending = false; });
  }, 30_000);
  return () => { active = false; cancel(timer); };
}
