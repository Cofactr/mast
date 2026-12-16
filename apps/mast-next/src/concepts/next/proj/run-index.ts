import type { ProjectSnapshot } from "../../../api/generated/ProjectSnapshot";

const cache = new WeakMap<ProjectSnapshot, { startedTickets: Set<string>; hasPlanningRun: boolean }>();
const empty = { startedTickets: new Set<string>(), hasPlanningRun: false };
/** Index once per immutable project snapshot, never once per ticket row. */
export function runIndex(snapshot: ProjectSnapshot | undefined) {
  if (!snapshot) return empty;
  const previous = cache.get(snapshot);
  if (previous) return previous;
  const result = { startedTickets: new Set<string>(), hasPlanningRun: false };
  for (const run of snapshot.runs) {
    if (run.ticketId) result.startedTickets.add(run.ticketId); else result.hasPlanningRun = true;
  }
  cache.set(snapshot, result);
  return result;
}
