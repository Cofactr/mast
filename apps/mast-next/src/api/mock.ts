import type { EvidenceKind, MastApi, Snapshot, Step } from "./types";
const names = ["Harbor", "Atlas", "Orchard", "Beacon", "Northstar", "Fieldnote"];
const steps: Step[][] = [
  [
    { id: "plan", name: "Plan", gate: true },
    { id: "build", name: "Build" },
    { id: "review", name: "Review", gate: true },
    { id: "release", name: "Release" },
  ],
  [
    { id: "research", name: "Research" },
    { id: "design", name: "Design", gate: true },
    { id: "deliver", name: "Deliver" },
  ],
];
const projects = names.map((name, index) => ({
  id: `project-${index}`,
  name,
  description: ["A shared workspace for project work.", "A service for tracking field activity.", "A planning workspace for teams."][
    index % 3
  ],
  workflow: { id: `workflow-${index}`, name: "Project workflow", steps: steps[index % 2] },
  itemIds: Array.from({ length: index === 0 ? 30 : 6 }, (_, i) => `item-${index}-${i}`),
}));
const items = projects.flatMap((project, p) =>
  project.itemIds.map((id, i) => ({
    id,
    projectId: project.id,
    title:
      [
        "Define the scope",
        "Review the implementation",
        "Prepare the release",
        "Verify the results",
        "Design the interface",
        "Document the workflow",
      ][i % 6] + ` ${i + 1}`,
    stepId: project.workflow.steps[i % project.workflow.steps.length].id,
    status: (["working", "waiting", "idle", "done"] as const)[i % 4],
    chatId: `chat-${p}-${i}`,
    link: `mast://open/item/${id}`,
    linearUrl: `https://example.com/items/${id}`,
    prUrl: `https://example.com/pull/${i + 1}`,
  })),
);
const kinds: EvidenceKind[] = ["mock", "plan", "sheet", "diff", "tests", "pr", "ci", "release"];
const evidenceTitles = [
  "Interface mock",
  "Project plan",
  "Decision sheet",
  "Changes",
  "Test results",
  "Pull request",
  "Continuous integration",
  "Release notes",
];
const decisions = items
  .filter((item) => Number(item.id.split("-")[2]) < 5)
  .map((item, i) => ({
    id: `decision-${i}`,
    itemId: item.id,
    kind: i % 2 ? "Review" : "Approval",
    title: ["Approve the proposed approach", "Review the changes", "Choose the release scope"][i % 3],
    description: "Review the evidence and make a decision in Mast.",
    evidence: [
      {
        id: `evidence-${i}`,
        kind: kinds[i % 8],
        title: evidenceTitles[i % 8],
        body: "This evidence describes the proposed work and the checks completed by the team.",
      },
    ],
  }));
const chats = items.slice(0, 50).map((item, i) => ({
  id: item.chatId!,
  itemId: item.id,
  title: item.title,
  status: item.status,
  entries: [
    { id: "request", author: "You", text: "Please review this work and report the result.", time: "9:12 AM" },
    {
      id: "response",
      author: "Agent",
      text: "I reviewed the work and collected the relevant evidence. The next decision is ready in the inbox.",
      time: "9:18 AM",
    },
  ],
}));
export const snapshot: Snapshot = {
  projects,
  items,
  decisions,
  chats,
  vitals: {
    working: 12,
    waiting: 8,
    idle: 30,
    accounts: [
      { name: "Account A", usage: 62, history: [20, 28, 34, 39, 46, 55, 62] },
      { name: "Account B", usage: 38, history: [12, 16, 22, 21, 29, 33, 38] },
    ],
    diskFreeGb: 248,
    cpuPercent: 18,
    memoryGb: 24,
  },
};
export const mockApi: MastApi = {
  async readSnapshot() {
    return snapshot;
  },
  subscribe() {
    return () => {};
  },
};
