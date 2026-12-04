import { PRESETS } from "../concepts/next/wf/schema";
import { PROJECTS, setProjectItems } from "../concepts/next/proj/sim";
import { initialWorld } from "../world";
import { DEPOT_ITEMS, MAST_ITEMS, PORTAL_ITEMS, QUOTES_ITEMS } from "./mock-items";
import { seedScale } from "./mock-world";
import type { Ask } from "../world";
import { longTranscript, scaleSnapshot } from "./mock-scale";
import { layoutOf, toDefinition } from "../workflow/adapter.ts";
import { MOCK_CARDS } from "./mock-cards";
import { plain } from "../live/board";
import type { Chat, Item, Snapshot, Vitals } from "./contract";
import { createMockQueue } from "./mock-queue";
import { createMockSearch } from "./mock-search";
import { createMockArtifacts } from "./mock-artifacts";
import { createMockActions, type MockHost } from "./mock-actions";
import type { StreamMessage } from "./stream";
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

/** About 60 more messages: you ask for the next step, the agent runs a few commands and answers, now and then with a card. */
function longConversation() {
  const out: object[] = [];
  const steps = ["npm run lint", "npm test -- alert-tile", "git diff --stat", "cargo check -p mast-ui", 'rg -n "alert" src'];
  for (let i = 0; i < 30; i++) {
    out.push({
      id: `lu${i}`,
      role: "user",
      createdAt: NOW,
      status: "done",
      parts: [{ id: `lup${i}`, kind: "text", text: `Next: step ${i + 1} of the alert tile?` }],
    });
    out.push({
      id: `la${i}`,
      role: "assistant",
      createdAt: NOW,
      status: "done",
      parts: [
        ...Array.from({ length: 2 + (i % 3) }, (_, k) => ({
          id: `lt${i}-${k}`,
          kind: "tool",
          call: { kind: "command", command: steps[(i + Math.floor(k / 2)) % steps.length] },
          output: Array.from({ length: 2 + ((i + k) % 6) }, (_, n) => `line ${n + 1} of the output for step ${i + 1}`).join("\n"),
          isError: false,
        })),
        { id: `lx${i}`, kind: "text", text: `Step ${i + 1} is done. The checks pass and the diff is small.` },
        ...(i % 10 === 9 ? [{ id: `lc${i}`, kind: "card", card: MOCK_CARDS[i % MOCK_CARDS.length], text: "" }] : []),
      ],
    });
  }
  return out;
}
/** The options a decision offers, in the ids the engine uses. */
function optionsOf(a: Ask): Snapshot["decisions"][number]["options"] {
  const o = (id: string, label: string) => ({ id, label, detail: null });
  if (a.kind === "Ready to merge") return [o("approved", "Merge"), o("declined", "Hold")];
  if (a.kind === "Approval")
    return a.cat === "review"
      ? [o("approved", "Approve"), o("changesRequested", "Request changes")]
      : [o("approved", "Approve"), o("declined", "Decline")];
  if (a.options.length) return a.options.map((x) => o(x.key, x.label));
  return [o("answered", "Answer"), o("dismissed", "Dismiss")];
}
/** The mock model written out as the bridge would serve it. */
const NOW = Date.now();
const entry = (
  id: string,
  hoursAgo: number,
  kind: Snapshot["recent"][number]["kind"],
  title: string,
  extra: Partial<Snapshot["recent"][number]> = {},
): Snapshot["recent"][number] => ({
  id,
  at: NOW - hoursAgo * 3_600_000,
  kind,
  title,
  projectId: "depot",
  itemId: null,
  chatId: null,
  deepLink: `mast://open/item/${id}`,
  outcome: null,
  via: null,
  ...extra,
});
const MOCK_RECENT = [
  entry("r1", 2, "itemStatusChanged", "Cycle count variance", { outcome: "merged" }),
  entry("r2", 3, "itemStatusChanged", "Carrier delay chip", { outcome: "merged" }),
  entry("r3", 5, "chatFinished", "DEP-4101 worker", { chatId: "s-4101" }),
  entry("r4", 6, "decisionResolved", "Open PR: DEP-4099", { outcome: "approved", via: "you" }),
  entry("r5", 30, "chatFinished", "An older chat"),
];
/** Items shaped like a real Mast: a project item with sections, tickets under Tickets, and a "PR reviews" container with review requests. */
function shapedItems(items: Snapshot["items"]): { items: Snapshot["items"]; decisions: Snapshot["decisions"] } {
  const base = { spaceId: "northwind", externalReferences: [], chatIds: [], completedAt: null, itemRef: null };
  const make = (
    id: string,
    title: string,
    parentId: string | null,
    projectId: string | null,
    status = "active",
  ): Snapshot["items"][number] => ({
    ...base,
    id,
    title,
    parentId,
    projectId,
    status,
    statusLabel: plain(status),
    depth: parentId === null ? 0 : parentId === "depot-root" || parentId === "reviews" ? 1 : 2,
    isProject: id === "depot-root",
    createdAt: NOW - 86_400_000,
    itemUrl: `mast://open/item/${id}`,
  });
  const tickets = items.map((i) => (i.projectId === "depot" ? { ...i, parentId: "depot-tickets", depth: 2 } : i));
  const shaped = [
    make("depot-root", "Depot dashboard critical alerts", null, "depot"),
    make("depot-planning", "Planning", "depot-root", "depot", "done"),
    make("depot-design", "Design", "depot-root", "depot"),
    make("depot-tickets", "Tickets", "depot-root", "depot"),
    make("reviews", "PR reviews", null, null),
    make("rev-1", "Review requested: PR 5812, stop duplicate alerts", "reviews", null, "userActionRequired"),
    make("rev-2", "Review requested: PR 5795, disable merge when a part is selected", "reviews", null, "userActionRequired"),
  ];
  const long =
    "Author: @dana Requested: 2026-11-17T23:43:21Z CI: failing https://github.com/example/ui/pull/5812 The alert tile now shows one row per offer type. Please check: 1. The empty state. 2. The loading state. 3. The keyboard order. Then confirm the tile still renders when the feed is late. Independent review found no actionable issues. The change touches the tile, its loading state and the feed adapter, so please also run it against the slow-feed fixture before you approve.";
  const decision = (id: string, itemId: string, text: string, info: string): Snapshot["decisions"][number] => ({
    id,
    itemId,
    itemTitle: null,
    createdAt: NOW - 1_000,
    chatId: null,
    kind: "review",
    text,
    info,
    links: [],
    facts: [],
    revision: "1",
    options: [
      { id: "approved", label: "Approve", detail: null },
      { id: "changesRequested", label: "Request changes", detail: null },
    ],
    deepLink: { kind: "projectCoordinator", chatId: null, url: `mast://open/item/${itemId}`, note: null },
  });
  return {
    items: [...tickets, ...shaped],
    decisions: [
      {
        ...decision("rev-d1", "rev-1", "Review requested: PR 5812, stop duplicate alerts", long),
        links: [{ label: "Diff and CI", target: { type: "diff" as const, branch: "alert-tile" } }],
        facts: [{ label: "Checks", value: "failing" }],
      },
      {
        ...decision(
          "rev-d3",
          "rev-1",
          "Which door numbering does the sheet use?",
          "The dock sheet starts at door 1 in one place and door 0 in another.",
        ),
        kind: "question",
        options: [
          { id: "answered", label: "Answer", detail: null },
          { id: "dismissed", label: "Dismiss", detail: null },
        ],
      },
      {
        ...decision(
          "rule-1",
          "rev-1",
          "Review proposed approval rule: Codex: headless Playwright tests in prototype worktrees",
          'Review this proposed rule. Accept rule enables it; agents cannot enable rules. { "label": "Codex: headless Playwright tests", "argvPrefix": ["npx", "playwright", "test"] }',
        ),
        createdAt: NOW - 2_000,
      },
      {
        ...decision("dep-sheet", "DEP-4103", "Decide 7 open rows in Depot dashboard: decisions", "Revision 11"),
        createdAt: NOW - 3 * 86_400_000,
      },
      decision("rev-d2", "rev-2", "Review requested: PR 5795, disable merge when a part is selected", long.replace("5812", "5795")),
    ],
  };
}
export function mockSnapshot(model: Pick<ViewModel, "world" | "items">, shaped = false): Snapshot {
  const w = model.world;
  const projectIds = [...new Set([...Object.keys(PROJECTS), ...w.asks.map((a) => a.project).filter((p): p is string => !!p)])];
  const originOf = (a: (typeof w.asks)[number]) => w.agents.find((x) => x.ask === a.id || x.name === a.owner)?.id ?? null;
  const chatOf = (ticket: string) => w.agents.filter((a) => a.name.startsWith(ticket)).map((a) => a.id);
  const snap: Snapshot = {
    connection: "connected",
    ready: true,
    readOnly: true,
    loading: [],
    recent: MOCK_RECENT,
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
        depth: 0,
        isProject: false,
        completedAt: null,
        itemRef: null,
        createdAt: NOW - 2 * 86_400_000,
        title: s.title,
        status: s.at,
        statusLabel: plain(s.at),
        externalReferences: s.pr ? [{ kind: "pr", url: `https://example.invalid/pr/${s.pr}`, label: `PR #${s.pr}` }] : [],
        chatIds: chatOf(s.id),
        itemUrl: `mast://open/item/${s.id}`,
      })),
    ),
    decisions: w.asks
      .filter((a) => !a.res)
      .map((a, i) => ({
        id: a.id,
        itemId: a.ticket ?? a.owner,
        itemTitle: null,
        createdAt: NOW - (i + 1) * 60_000,
        chatId: originOf(a),
        kind: a.cat ?? a.kind,
        text: a.title,
        info: a.detail || null,
        links: [],
        facts: [],
        revision: "1",
        options: optionsOf(a),
        deepLink: originOf(a)
          ? { kind: "originChat", chatId: originOf(a), url: `mast://open/chat/${originOf(a)}`, note: null }
          : { kind: "projectCoordinator", chatId: null, url: `mast://open/chat/coordinator-${a.project ?? "mast"}`, note: null },
      })),
    chats: w.agents.map((a, i) => ({
      id: a.id,
      title: `[Mast system message] ${a.name}`,
      displayTitle: a.name,
      status: a.state,
      model: a.model,
      harness: harnessOf(a.model),
      parentId: null,
      lastActivityAt: a.old ? NOW - (10 + i) * 86_400_000 : NOW - i * 120_000,
      isActive: a.state !== "idle",
      deepLink: `mast://open/chat/${a.id}`,
    })),
    accounts: [],
  };
  if (!shaped) return snap;
  const extra = shapedItems(snap.items);
  // two projects carry their definition, the way the bridge serves it; the others keep derived columns
  const flow = (
    presetId: string,
    version: number,
    latestVersion: number,
    hasOverrides: boolean,
    problems: Snapshot["projects"][number]["workflow"] extends infer W ? (W extends { problems: infer P } ? P : never) : never,
  ) => ({
    name: presetId === "github-issues" ? "GitHub issues project" : "Northwind project",
    definitionId: presetId,
    version,
    latestVersion,
    hasOverrides,
    definition: toDefinition(structuredClone(PRESETS.find((x) => x.id === presetId)!.file)),
    problems,
  });
  const withDefinition = (p: Snapshot["projects"][number]): Snapshot["projects"][number] =>
    p.id === "quotes"
      ? { ...p, workflow: flow("northwind-project", 3, 4, true, []) }
      : p.id === "portal"
        ? {
            ...p,
            workflow: flow("github-issues", 1, 1, false, [
              { code: "stale_template", node: null, message: "This workflow is a copy of an older version of its template." },
            ]),
          }
        : p;
  // the engine recorded a step for some quote items; the rest have none
  const step = (nodeId: string) => ({ nodeId, updatedAt: NOW - 3_600_000, setBy: { kind: "agent" as const, deviceId: "mock" } });
  const stepped = extra.items.map((i) =>
    i.id === "QTE-11" ? { ...i, workflowStep: step("implement") } : i.id === "QTE-12" ? { ...i, workflowStep: step("review") } : i,
  );
  return { ...snap, projects: snap.projects.map(withDefinition), items: stepped, decisions: [...snap.decisions, ...extra.decisions] };
}
export function mockVitals(model: Pick<ViewModel, "world">): Vitals {
  const ag = model.world.agents;
  const accounts: Vitals["accounts"] = [
    {
      id: "claude-work",
      name: "Claude Work",
      harness: "claude",
      usagePercent: 72,
      usage: 0.9,
      usageUnavailableReason: null,
      usageHistory: [0, 0.05, 0.15, 0.3, 0.42, 0.5, 0.61, 0.74, 0.83, 0.9],
    },
    {
      id: "claude-personal",
      name: "Claude Personal",
      harness: "claude",
      usagePercent: 18,
      usage: 0.3,
      usageUnavailableReason: null,
      usageHistory: [0, 0, 0.02, 0.08, 0.1, 0.12, 0.2, 0.24, 0.27, 0.3],
    },
    {
      id: "codex-personal",
      name: "Codex Personal",
      harness: "codex",
      usagePercent: 34,
      usage: 0.6,
      usageUnavailableReason: null,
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
export function createMockApi(opts: { bare?: boolean; loading?: boolean; patch?: boolean; long?: boolean; scale?: boolean } = {}): MastApi {
  const model = buildMockModel();
  /** Three decisions link to artifacts: a sheet with rows, a plan with questions and an options page. */
  const ARTIFACT_LINKS: Record<string, [string, string]> = {
    "dep-sheet": ["art-sheet", "Decision sheet"],
    "rev-d1": ["art-plan", "Plan"],
    "rule-1": ["art-pick", "Design options"],
  };
  const linked = (x: Snapshot): Snapshot => ({
    ...x,
    decisions: x.decisions.map((d) =>
      ARTIFACT_LINKS[d.id]
        ? {
            ...d,
            links: [...d.links, { label: ARTIFACT_LINKS[d.id][1], target: { type: "artifact" as const, id: ARTIFACT_LINKS[d.id][0] } }],
          }
        : d,
    ),
  });
  const full = opts.scale ? scaleSnapshot() : linked(mockSnapshot(model, !!opts.bare));
  const many = (x: Snapshot): Snapshot =>
    opts.long
      ? {
          ...x,
          chats: x.chats.map((c, i) =>
            i < 12 ? { ...c, status: "waiting", isActive: true } : { ...c, status: "working", isActive: true },
          ),
        }
      : x;
  const snapshot: Snapshot = opts.loading
    ? { ...full, ready: false, loading: ["spaces"], projects: [], items: [], decisions: [] }
    : many(full);
  let readOnly = true;
  let decisions = snapshot.decisions;
  const asked = new Map<string, number>();
  const listeners = new Map<(m: StreamMessage) => void, number>();
  let chats = snapshot.chats;
  let items = snapshot.items;
  let knownChats = new Set(chats.map((c) => c.id));
  const current = (): Snapshot => ({ ...snapshot, readOnly, decisions, chats, items });
  const metadata = () => ({
    connection: snapshot.connection,
    ready: snapshot.ready,
    readOnly,
    loading: snapshot.loading,
    spaces: snapshot.spaces,
  });
  const none = { projects: [], items: [], decisions: [], chats: [], accounts: [] };
  /** Tell every subscriber what changed: a full snapshot in the legacy mode, a sequenced patch in patch mode. */
  const emit = (removedDecisions: string[], skip = 0, changes: { chats: Chat[]; items: Item[]; removedChats: string[] } | null = null) => {
    for (const [cb, seq] of [...listeners]) {
      if (!opts.patch) {
        cb({ snapshot: current() });
        continue;
      }
      const next = seq + 1 + skip;
      listeners.set(cb, next);
      cb({
        contractVersion: 1,
        type: "patch",
        seq: next,
        upserts: { ...none, chats: changes?.chats ?? [], items: changes?.items ?? [], recent: [] },
        removes: { ...none, decisions: removedDecisions, chats: changes?.removedChats ?? [], recent: [] },
        metadata: metadata(),
      });
    }
  };
  // what the actions change: chats, items and the transcripts' later messages
  const extra = new Map<string, Record<string, unknown>[]>();
  const watchers = new Map<string, Set<() => void>>();
  let said = 0;
  const host: MockHost = {
    chats: () => chats,
    items: () => items,
    setChats: (next) => void (chats = next),
    setItems: (next) => void (items = next),
    say: (chatId, role, text, status = "done") => {
      const id = `x${++said}`;
      extra.set(chatId, [
        ...(extra.get(chatId) ?? []),
        { id, role, createdAt: Date.now(), status, parts: [{ id: `${id}p`, kind: "text", text }] },
      ]);
      watchers.get(chatId)?.forEach((f) => f());
      return id;
    },
    ask: (chatId, requestId, questions) => {
      const id = `x${++said}`;
      extra.set(chatId, [
        ...(extra.get(chatId) ?? []),
        {
          id,
          role: "assistant",
          createdAt: Date.now(),
          status: "done",
          parts: [{ id: `${id}p`, kind: "input", requestId, questions, resolved: false }],
        },
      ]);
      watchers.get(chatId)?.forEach((f) => f());
    },
    fail: (chatId, message) => {
      const id = `x${++said}`;
      extra.set(chatId, [
        ...(extra.get(chatId) ?? []),
        { id, role: "assistant", createdAt: Date.now(), status: "done", parts: [{ id: `${id}p`, kind: "error", message }] },
      ]);
      watchers.get(chatId)?.forEach((f) => f());
      return id;
    },
    resolveInput: (chatId, requestId) => {
      let found = false;
      extra.set(
        chatId,
        (extra.get(chatId) ?? []).map((m) => ({
          ...m,
          parts: ((m.parts as Record<string, unknown>[] | undefined) ?? []).map((p) => {
            if (p.kind === "input" && p.requestId === requestId && !p.resolved) {
              found = true;
              return { ...p, resolved: true };
            }
            return p;
          }),
        })),
      );
      watchers.get(chatId)?.forEach((f) => f());
      return found;
    },
    settle: (chatId, messageId) => {
      extra.set(
        chatId,
        (extra.get(chatId) ?? []).map((m) => (m.id === messageId ? { ...m, status: "done" } : m)),
      );
      watchers.get(chatId)?.forEach((f) => f());
    },
    enqueue: () => {},
    hasOpenRequests: (itemId) => decisions.some((d) => d.itemId === itemId),
    changed: () => {
      const now = new Set(chats.map((c) => c.id));
      const removedChats = [...knownChats].filter((id) => !now.has(id));
      knownChats = now;
      emit([], 0, { chats, items, removedChats });
    },
  };
  const queue = createMockQueue({
    deliver: (chatId, text) => {
      host.say(chatId, "user", text, "done");
      setTimeout(() => host.say(chatId, "assistant", "Got it. I’ll pick that up."), 300);
    },
    stop: (chatId) => {
      chats = chats.map((c) => (c.id === chatId ? { ...c, status: "idle", isActive: false } : c));
      host.changed();
    },
  });
  host.enqueue = (chatId, text, attachments) => void queue.enqueue(chatId, text, attachments);
  const actions = createMockActions(host);
  const artifacts = createMockArtifacts();
  if (typeof window !== "undefined") {
    (window as unknown as { __mockInjectGap: () => void }).__mockInjectGap = () => emit([], 1);
    (window as unknown as { __mockTouch: () => void }).__mockTouch = () => emit([]);
  }
  return {
    actions,
    queue: queue.api,
    artifacts,
    watchWorkspaceSearch: createMockSearch(),
    getParsedArtifactContent: artifacts.reads.getParsedArtifactContent,
    getArtifactDrift: artifacts.reads.getArtifactDrift,
    watchArtifacts: artifacts.reads.watchArtifacts,
    getSnapshot: async () => current(),
    resolveDecision: async (decisionId: string, optionId: string) => {
      await new Promise((r) => setTimeout(r, 120));
      const d = decisions.find((x) => x.id === decisionId);
      if (!d) throw new Error("The request is no longer available.");
      if (decisionId === "q-preview") throw new Error("This request changed in Mast. Reload and try again.");
      if (d.text.startsWith("Ready to merge") && optionId === "approved") {
        const key = `${decisionId}:${optionId}`;
        const first = asked.get(key);
        if (first === undefined || Date.now() - first > 5000) {
          asked.set(key, Date.now());
          return { status: "confirmationRequired" as const };
        }
      }
      decisions = decisions.filter((x) => x.id !== decisionId);
      emit([decisionId]);
      return { status: "resolved" as const };
    },
    setReadOnly: async (next: boolean) => {
      await new Promise((r) => setTimeout(r, 150));
      readOnly = next;
      emit([]);
    },
    getVitals: async () => {
      const v = mockVitals(model);
      // labels as long as the real bridge's: several accounts, no usage figures
      return opts.long
        ? {
            ...v,
            working: 14,
            diskFreeBytes: 128e9,
            memoryUsedBytes: 36.9e9,
            accounts: ["claude-code", "Codex", "cursor", "Claude Personal"].map((name, i) => ({
              id: `l${i}`,
              name,
              harness: i === 1 ? "codex" : "claude",
              usagePercent: null,
              usage: null,
              usageUnavailableReason: "No usage figure from this account",
              usageHistory: null,
            })),
          }
        : v;
    },
    getExtras: async () =>
      opts.bare || opts.scale
        ? null
        : {
            world: model.world,
            items: model.items,
            // the mock's workflow files, served the way the bridge will: a definition and its drawing
            workflows: Object.fromEntries(Object.entries(model.workflows).map(([n, f]) => [n, toDefinition(f)])),
            layouts: Object.fromEntries(Object.entries(model.workflows).map(([n, f]) => [n, layoutOf(f)])),
          },
    watchTranscript: (chatId, rawCallback) => {
      let base: unknown[] = [];
      const push = () => rawCallback({ chatId, historyPending: false, messages: [...base, ...(extra.get(chatId) ?? [])] });
      const callback = (t: { messages: unknown[] }) => {
        base = t.messages;
        push();
      };
      const set = watchers.get(chatId) ?? new Set();
      set.add(push);
      watchers.set(chatId, set);
      const stop = () => void set.delete(push);
      if (opts.scale) {
        callback({ messages: longTranscript(300) });
        return stop;
      }
      const part = (id: string, kind: string, extra: object) => ({ id, kind, ...extra });
      callback({
        messages: [
          {
            id: "m1",
            role: "user",
            createdAt: NOW,
            status: "done",
            parts: [part("p1", "text", { text: "Where are we on the alert tile?" })],
          },
          {
            id: "m2",
            role: "assistant",
            createdAt: NOW,
            status: "done",
            parts: [
              part("p2", "tool", {
                call: { kind: "command", command: "npm test -- alert-tile" },
                output:
                  "PASS alert-tile.render\nPASS alert-tile.empty\nPASS alert-tile.loading\nPASS alert-tile.keyboard\nTests: 4 passed, 4 total",
                isError: false,
              }),
              part("p3", "tool", {
                call: { kind: "command", command: "git status --short" },
                output: " M src/alert-tile.tsx",
                isError: false,
              }),
              part("p4", "text", { text: "The tile is built and its tests pass. One question is open about the empty state." }),
            ],
          },
          ...MOCK_CARDS.map((c, i) => ({
            id: `c${i}`,
            role: "assistant",
            createdAt: NOW,
            status: "done",
            parts: [part(`pc${i}`, "card", { card: c, text: c.stateLine })],
          })),
          ...longConversation(),
        ],
      });
      return stop;
    },
    subscribe: (cb) => {
      if (opts.patch) {
        // a new stream starts with a full snapshot
        listeners.set(cb, 1);
        setTimeout(() => listeners.has(cb) && cb({ contractVersion: 1, type: "snapshot", seq: 1, snapshot: current() }), 0);
      } else listeners.set(cb, 0);
      return () => void listeners.delete(cb);
    },
  };
}
