import { PRESETS } from "../concepts/next/wf/schema";
import { wf } from "../concepts/next/wf/store";
import { initialWorld, store } from "../world";
import { bridge } from "./bridge";
import { setDomainStore } from "./domain";
import { createSyntheticDomain } from "./domain-synthetic";
import { DEPOT_ITEMS, MAST_ITEMS, PORTAL_ITEMS, QUOTES_ITEMS } from "./mock-items";
import { seedScale } from "./mock-world";
import { PROJECTS, setProjectItems } from "./synthetic-projects";

/**
 * The walkthrough: the prototype's scripted story on invented data, for showing the screens. It has no bridge, no mock API and no
 * extras: the synthetic world is built here and served as a domain. Stand-in data only; nothing here is Mast Next's own store.
 */
export function startWalkthrough(): void {
  setProjectItems({ depot: DEPOT_ITEMS, quotes: QUOTES_ITEMS, portal: PORTAL_ITEMS, mast: MAST_ITEMS });
  const world = initialWorld();
  seedScale(world);
  const workflows: Record<string, ReturnType<typeof structuredClone<(typeof PRESETS)[number]["file"]>>> = {};
  for (const p of Object.values(PROJECTS)) {
    const file = structuredClone(PRESETS.find((x) => x.id === p.preset)!.file);
    file.name = p.doc;
    if (p.id === "quotes") file.trigger = { kind: "linear", source: "Supplier quote import", into: "project" };
    workflows[p.doc] = file;
  }
  wf.hydrate(workflows);
  store.restore(world);
  const b = bridge.get();
  bridge.set({
    ...b,
    snapshot: { ...b.snapshot, connection: "connected", ready: true, readOnly: true },
    vitals: { ...b.vitals, cpuPercent: 60, memoryUsedBytes: 13e9, memoryTotalBytes: 32e9, diskFreeBytes: 139e9 },
    hasWorkflows: true,
  });
  setDomainStore(createSyntheticDomain());
}
