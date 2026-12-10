import { toDefinition } from "../../../workflow/adapter.ts";
import { validate as check } from "../../../workflow/validate.ts";
import type { Problem, WfFile } from "./schema";

/** The Problems panel's list: what the workflow module's validator finds, in its plain words. */
export function validate(f: WfFile): Problem[] {
  return check(toDefinition(f)).map((p, i) => ({
    id: `${p.code}:${p.node ?? ""}:${i}`,
    sev: "error" as const,
    msg: [p.code.replaceAll("_", " "), ...Array.from(p.message.matchAll(/‘([^’]+)’/g), (match) => match[1]), ...(p.node && !p.message.includes(`‘${f.nodes[p.node]?.title}’`) ? [f.nodes[p.node]?.title ?? p.node] : [])].join(" · "),
    node: p.node ?? undefined,
  }));
}
