import { PRESETS } from "../wf/schema";
import { getWf, wf } from "../wf/store";
import { PROJECTS } from "./sim";

/** Make sure every project's workflow file exists in the project (copied from its preset), and replace an older copy of a template. */
export function ensureDefs() {
  for (const p of Object.values(PROJECTS)) {
    const preset = PRESETS.find((x) => x.id === p.preset)!;
    const d = getWf().docs[p.doc];
    const stale = d && d.good.template !== preset.file.template;
    if (stale) wf.close(p.doc);
    if (!d || stale) {
      wf.createQuiet(p.preset, p.doc);
      if (p.id === "quotes") wf.setTrigger(p.doc, { kind: "linear", source: "Supplier quote import", into: "project" });
    }
  }
}
