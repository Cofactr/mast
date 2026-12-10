import type { WorkflowLibrary } from "../../../api/generated/bridge/workflows";
import type { WorkflowVersion } from "../../../api/generated/WorkflowVersion";

const cache = new WeakMap<WorkflowLibrary, ReadonlyMap<string, WorkflowVersion[]>>();
export function versionsByWorkflow(library: WorkflowLibrary): ReadonlyMap<string, WorkflowVersion[]> {
  const cached = cache.get(library);
  if (cached) return cached;
  const index = new Map<string, WorkflowVersion[]>();
  for (const version of library.versions) {
    const versions = index.get(version.workflowId) ?? [];
    versions.push(version);
    index.set(version.workflowId, versions);
  }
  cache.set(library, index);
  return index;
}
