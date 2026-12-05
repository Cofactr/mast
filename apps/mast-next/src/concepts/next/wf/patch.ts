import type { JsonValue } from "../../../api/generated/serde_json/JsonValue";
import type { PatchOperation } from "../../../api/generated/bridge/workflows";

/** Build a patch against the selected shared version so an upgrade can reapply
 * the project's changes without replacing the entire new definition. */
export function definitionPatch(base: JsonValue, edited: JsonValue): PatchOperation[] {
  const operations: PatchOperation[] = [];
  const visit = (before: JsonValue, after: JsonValue, path: string) => {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (before && after && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
      const left = before as Record<string, JsonValue>;
      const right = after as Record<string, JsonValue>;
      const child = (key: string) => `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
      for (const key of Object.keys(left)) if (!(key in right)) operations.push({ op: "remove", path: child(key) });
      for (const key of Object.keys(right)) {
        if (!(key in left)) operations.push({ op: "add", path: child(key), value: right[key] });
        else visit(left[key], right[key], child(key));
      }
      return;
    }
    operations.push({ op: "replace", path, value: after });
  };
  visit(base, edited, "");
  return operations;
}
