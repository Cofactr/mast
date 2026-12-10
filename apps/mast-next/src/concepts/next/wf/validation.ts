import { toDefinition } from "../../../workflow/adapter.ts";
import { validate as check } from "../../../workflow/validate.ts";
import type { Problem, WfFile } from "./schema";

/** The Problems panel's list: what the workflow module's validator finds, in its plain words. */
export function validate(f: WfFile): Problem[] {
  return check(toDefinition(f)).map((p, i) => ({
    id: `${p.code}:${p.node ?? ""}:${i}`,
    sev: "error" as const,
    msg: `${p.code.replaceAll("_", " ")}${p.node ? ` · ${f.nodes[p.node]?.title ?? p.node}` : ""}`,
    node: p.node ?? undefined,
  }));
}
