import { PRESETS } from "../concepts/next/wf/schema";
import { PROJECTS, setProjectItems } from "../concepts/next/proj/sim";
import { initialWorld } from "../world";
import { DEPOT_ITEMS, MAST_ITEMS, PORTAL_ITEMS, QUOTES_ITEMS } from "./mock-items";
import { seedScale } from "./mock-world";
import type { Snapshot, Vitals } from "./contract";
import type { MastApi, ViewModel } from "./types";

/** The mock Mast: invented projects, items, chats and decisions at about the size of a real workload. */
export function buildMockModel(): Pick<ViewModel, "world" | "items" | "workflows"> & Partial<ViewModel> {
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

const SPACE_OF: Record<string, string> = { mast: "mast", portal: "mast", nextgen: "mast", ops: "mast", bench: "mast" };
const NAMES: Record<string, string> = {
  mast: "Mast",
  nextgen: "Next-gen app",
  depot: "Depot dashboard",
  portal: "Supplier portal",
  ops: "Docs and ops",
  bench: "Benchmarks",
  quotes: "Supplier quotes",
};
const harnessOf = (model: string) => (/gpt|codex/i.test(model) ? "codex" : "claude");

/** The mock model written out as the bridge would serve it. */
export function mockSnapshot(model: Pick<ViewModel, "world" | "items">): Snapshot {
  const w = model.world;
  const projectIds = [...new Set([...Object.keys(PROJECTS), ...w.asks.map((a) => a.project).filter((p): p is string => !!p)])];
  const chatOf = (ticket: string) => w.agents.filter((a) => a.name.startsWith(ticket)).map((a) => a.id);
  return {
    connection: "connected",
    spaces: [
      { id: "northwind", name: "Northwind" },
      { id: "mast", name: "Mast" },
    ],
    projects: projectIds.map((id) => ({ id, spaceId: SPACE_OF[id] ?? "northwind", name: NAMES[id] ?? id })),
    items: Object.entries(model.items).flatMap(([pid, seeds]) =>
      seeds.map((s) => ({
        id: s.id,
        spaceId: SPACE_OF[pid] ?? "northwind",
        projectId: pid,
        parentId: null,
        title: s.title,
        status: s.at,
        externalReferences: s.pr ? [{ kind: "pr", url: `https://example.invalid/pr/${s.pr}`, label: `PR #${s.pr}` }] : [],
        chatIds: chatOf(s.id),
        itemUrl: `mast://open/item/${s.id}`,
      })),
    ),
    decisions: w.asks
      .filter((a) => !a.res)
      .map((a) => ({
        id: a.id,
        itemId: a.ticket ?? a.owner,
        chatId: w.agents.find((x) => x.ask === a.id || x.name === a.owner)?.id ?? null,
        kind: a.cat ?? a.kind,
        text: a.title,
        info: a.detail || null,
        links: [],
        facts: [],
      })),
    chats: w.agents.map((a) => ({ id: a.id, title: a.name, status: a.state, model: a.model, harness: harnessOf(a.model), parentId: null })),
    accounts: [],
  };
}
export function mockVitals(model: Pick<ViewModel, "world">): Vitals {
  const ag = model.world.agents;
  const accounts: Vitals["accounts"] = [
    {
      id: "claude-work",
      name: "Claude Work",
      harness: "claude",
      usagePercent: 72,
      usageHistory: [0, 0.05, 0.15, 0.3, 0.42, 0.5, 0.61, 0.74, 0.83, 0.9],
    },
    {
      id: "claude-personal",
      name: "Claude Personal",
      harness: "claude",
      usagePercent: 18,
      usageHistory: [0, 0, 0.02, 0.08, 0.1, 0.12, 0.2, 0.24, 0.27, 0.3],
    },
    {
      id: "codex-personal",
      name: "Codex Personal",
      harness: "codex",
      usagePercent: 34,
      usageHistory: [0, 0.1, 0.12, 0.18, 0.3, 0.38, 0.41, 0.5, 0.56, 0.6],
    },
  ];
  return {
    working: ag.filter((a) => a.state === "working").length,
    waiting: ag.filter((a) => a.state === "waiting" || a.state === "needs").length,
    idle: ag.filter((a) => a.state === "idle" && !a.old).length,
    cpuPercent: 60,
    memoryUsedBytes: 13.0e9,
    memoryTotalBytes: 32e9,
    diskFreeBytes: Number(model.world.metrics.disk?.value ?? 139) * 1e9,
    accounts,
  };
}
/** The mock bridge. With `bare`, it serves only what the contract has, like the real bridge in slice 1. */
export function createMockApi(opts: { bare?: boolean } = {}): MastApi {
  const model = buildMockModel();
  const snapshot = mockSnapshot(model);
  return {
    getSnapshot: async () => snapshot,
    getVitals: async () => mockVitals(model),
    getExtras: async () => (opts.bare ? null : { world: model.world, items: model.items, workflows: model.workflows }),
    subscribe: () => () => {},
  };
}
