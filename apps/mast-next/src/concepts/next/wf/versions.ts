import type { WorkflowLibrary } from "../../../api/generated/bridge/workflows";

/** The store returns versions in creation order, including UUID-named versions. */
export function workflowVersions(library: WorkflowLibrary) {
  return library.workflows.filter((workflow) => !(library.archivedWorkflows ?? []).includes(workflow.id)).flatMap((workflow) => {
    const versions = library.versions.filter((version) => version.workflowId === workflow.id);
    const archived = new Set(library.archivedVersions ?? []);
    const visible = versions.map((version, index) => ({ version, index })).filter(({ version }) => !archived.has(version.id));
    return visible.map(({ version, index }) => {
      const latest = version.id === visible.at(-1)?.version.id;
      return ({
      version,
      number: index + 1,
      latest,
      label: `${workflow.name} · v${index + 1}${latest ? " (latest)" : ""}`,
    }); }).reverse();
  });
}

/** Keep patches whose paths still exist in the new shared definition. */
export function applicableOverrides(definition: unknown, operations: import("../../../api/generated/bridge/workflows").PatchOperation[]) {
  let document = structuredClone(definition) as unknown;
  const retained: typeof operations = [];
  const dropped: typeof operations = [];
  for (const operation of operations) {
    try {
      if (operation.path === "" && (operation.op === "add" || operation.op === "replace") && operation.value !== undefined) {
        document = structuredClone(operation.value);
        retained.push(operation);
        continue;
      }
      const copy = structuredClone(document) as unknown;
      const tokens = operation.path.split("/").slice(1).map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
      if (!operation.path.startsWith("/") || !tokens.length) throw new Error("Invalid path");
      let parent = copy as Record<string, unknown>;
      for (const token of tokens.slice(0, -1)) {
        if (!parent || typeof parent !== "object" || !(token in parent)) throw new Error("Missing parent");
        parent = parent[token] as Record<string, unknown>;
      }
      const key = tokens[tokens.length - 1];
      if (!parent || typeof parent !== "object") throw new Error("Missing parent");
      if (Array.isArray(parent)) {
        const index = key === "-" ? parent.length : Number(key);
        if (!Number.isInteger(index) || index < 0 || index > parent.length || (operation.op !== "add" && index === parent.length)) throw new Error("Invalid index");
        if (operation.op === "add") parent.splice(index, 0, operation.value);
        else if (operation.op === "remove") parent.splice(index, 1);
        else if (operation.op === "replace") parent[index] = operation.value;
        else throw new Error("Invalid operation");
      } else if (operation.op === "add") parent[key] = operation.value;
      else if (!(key in parent)) throw new Error("Missing field");
      else if (operation.op === "replace") parent[key] = operation.value;
      else if (operation.op === "remove") delete parent[key];
      else throw new Error("Invalid operation");
      document = copy;
      retained.push(operation);
    } catch { dropped.push(operation); }
  }
  return { retained, dropped };
}
