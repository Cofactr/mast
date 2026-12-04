/** Shown until the bridge's first complete snapshot, so a partial one never reads as an empty workspace. */
export function Loading() {
  return (
    <div className="mn-live-loading mut" data-testid="loading" role="status">
      Loading your projects…
    </div>
  );
}
