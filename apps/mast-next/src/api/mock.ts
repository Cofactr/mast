import { PRESETS } from "../concepts/next/wf/schema";
import { PROJECTS, setProjectItems } from "../concepts/next/proj/sim";
import { initialWorld } from "../world";
import { DEPOT_ITEMS, MAST_ITEMS, PORTAL_ITEMS, QUOTES_ITEMS } from "./mock-items";
import { seedScale } from "./mock-world";
import type { MastApi, ViewModel } from "./types";

/** The mock Mast: invented projects, items, chats and decisions at about the size of a real workload. */
export function buildMockModel(): ViewModel {
  const items = { depot: DEPOT_ITEMS, quotes: QUOTES_ITEMS, portal: PORTAL_ITEMS, mast: MAST_ITEMS };
  setProjectItems(items);
  const world = initialWorld();
  seedScale(world);
  const workflows: ViewModel["workflows"] = {};
  for (const p of Object.values(PROJECTS)) {
    const file = structuredClone(PRESETS.find((x) => x.id === p.preset)!.file);
    file.name = p.doc;
    if (p.id === "quotes") file.trigger = { kind: "linear", source: "Supplier quote import", into: "project" };
    workflows[p.doc] = file;
  }
  return { world, items, workflows };
}

export function createMockApi(): MastApi {
  return {
    readModel: async () => buildMockModel(),
    subscribe: () => () => {},
  };
}
