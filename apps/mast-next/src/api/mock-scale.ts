import type { Chat, Decision, Item, Snapshot } from "./contract";

/** A snapshot at real scale: 20 projects, 750 items, 112 decisions, 293 chats. Invented content, deterministic. */
export function scaleSnapshot(): Snapshot {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const NOW = Date.now();
  const spaces = [
    { id: "workspace", name: "workspace" },
    { id: "personal", name: "personal-workspace" },
  ];
  const projects = Array.from({ length: 20 }, (_, i) => ({
    id: `p${i}`,
    spaceId: i < 14 ? "workspace" : "personal",
    name: `Project ${i + 1} ${pick(["alerts", "labels", "kits", "import", "portal", "bench"])}`,
  }));
  const items: Item[] = [];
  const statuses = ["active", "pending", "userActionRequired", "done", "merged", "queued"];
  const mkItem = (id: string, title: string, parentId: string | null, projectId: string | null, depth: number, status: string): Item => ({
    id,
    spaceId: projectId ? projects.find((p) => p.id === projectId)!.spaceId : "workspace",
    projectId,
    parentId,
    depth,
    isProject: depth === 0,
    completedAt: null,
    createdAt: NOW - Math.floor(rnd() * 20) * 86_400_000,
    title,
    status,
    statusLabel: status,
    externalReferences:
      rnd() < 0.3
        ? [{ kind: "pr", url: `https://example.invalid/pr/${Math.floor(rnd() * 9000)}`, label: `PR #${Math.floor(rnd() * 9000)}` }]
        : [],
    chatIds: [],
    itemUrl: null,
    itemRef: null,
  });
  projects.forEach((p, pi) => {
    items.push(mkItem(`root${pi}`, p.name, null, p.id, 0, "active"));
    ["Planning", "Design", "Tickets"].forEach((s, si) =>
      items.push(mkItem(`sec${pi}-${si}`, s, `root${pi}`, p.id, 1, si === 0 ? "done" : "active")),
    );
    for (let k = 0; items.length < (pi + 1) * 37 + 0 && k < 40; k++)
      items.push(
        mkItem(
          `t${pi}-${k}`,
          `Ticket ${pi}-${k} ${pick(["Cycle count", "Label printer", "Scan flow", "Export", "Banner", "Tile", "Gauge"])}`,
          `sec${pi}-2`,
          p.id,
          2,
          pick(statuses),
        ),
      );
  });
  while (items.length < 750) items.push(mkItem(`x${items.length}`, `Extra ${items.length}`, "sec0-2", "p0", 2, pick(statuses)));
  const chats: Chat[] = Array.from({ length: 293 }, (_, i) => {
    const status = i < 40 ? "working" : i < 110 ? "waiting" : "idle";
    const item = items[Math.floor(rnd() * items.length)];
    item.chatIds.push(`c${i}`);
    return {
      id: `c${i}`,
      title: `Chat ${i} ${item.title}`,
      displayTitle: `Chat ${i} ${item.title}`,
      status,
      model: pick(["claude-opus-5-5", "gpt-6.1-terra"]),
      harness: pick(["claude", "codex"]),
      parentId: null,
      lastActivityAt: NOW - Math.floor(rnd() * 30 * 86_400_000),
      isActive: status !== "idle",
      deepLink: `mast://open/chat/c${i}`,
    };
  });
  const long =
    "Author: @dana Requested: 2026-11-17T23:43:21Z CI: failing https://github.com/example/ui/pull/5812 The tile now shows one row per offer type. Please check: 1. The empty state. 2. The loading state. 3. The keyboard order. Then confirm the tile still renders when the feed is late. Independent review found no actionable issues.";
  const decisions: Decision[] = Array.from({ length: 112 }, (_, i) => {
    const item = items[10 + Math.floor(rnd() * 700)];
    return {
      id: `d${i}`,
      itemId: item.id,
      itemTitle: item.title,
      createdAt: NOW - Math.floor(rnd() * 3 * 86_400_000),
      chatId: rnd() < 0.7 ? `c${40 + Math.floor(rnd() * 70)}` : null,
      kind: pick(["review", "question", "approval"]),
      text: `${pick(["Review requested", "Ready to merge", "Open PR", "Decide rows"])}: ${item.title}`,
      info: rnd() < 0.5 ? long : "Short description of what is being asked.",
      links: [],
      facts: [],
      revision: "1",
      options: [
        { id: "approved", label: "Approve", detail: null },
        { id: "declined", label: "Decline", detail: null },
      ],
      deepLink: { kind: "originChat", chatId: null, url: `mast://open/item/${item.id}`, note: null },
    };
  });
  return {
    connection: "connected",
    ready: true,
    readOnly: true,
    loading: [],
    recent: Array.from({ length: 40 }, (_, i) => ({
      id: `r${i}`,
      at: NOW - i * 1_800_000,
      kind: (["decisionResolved", "itemStatusChanged", "chatFinished"] as const)[i % 3],
      title: `Recent ${i}`,
      projectId: `p${i % 20}`,
      itemId: null,
      chatId: `c${i}`,
      deepLink: null,
      outcome: null,
      via: null,
    })),
    spaces,
    projects,
    items,
    decisions,
    chats,
    accounts: [],
  };
}
/** A long conversation of the given length: your questions, the agent's answers with tool steps, a card now and then. */
export function longTranscript(n: number) {
  return Array.from({ length: n }, (_, i) =>
    i % 2 === 0
      ? {
          id: `m${i}`,
          role: "user",
          createdAt: Date.now(),
          status: "done",
          parts: [{ id: `p${i}`, kind: "text", text: `Question ${i / 2 + 1}: how is the tile coming along?` }],
        }
      : {
          id: `m${i}`,
          role: "assistant",
          createdAt: Date.now(),
          status: "done",
          parts: [
            {
              id: `t${i}`,
              kind: "tool",
              call: { kind: "command", command: "npm test" },
              output: "PASS a\nPASS b\nPASS c\nPASS d",
              isError: false,
            },
            {
              id: `x${i}`,
              kind: "text",
              text: `Answer ${(i + 1) / 2}: the tile is built and its tests pass. ${"More detail about the change. ".repeat(3)}`,
            },
          ],
        },
  );
}
