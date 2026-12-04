export type Kind = "agent" | "gate" | "review" | "code" | "fanout" | "wait" | "end";
export interface WNode {
  id: string;
  kind: Kind;
  title: string;
  x: number;
  y: number;
  note?: string;
}
export interface WEdge {
  from: string;
  to: string;
  on?: string;
  loop?: { cap: number; node: string };
  arc?: number;
}
export interface WorkflowDef {
  id: string;
  title: string;
  w: number;
  h: number;
  nodes: WNode[];
  edges: WEdge[];
  note: string;
}
export const NODE_W = 148,
  NODE_H = 46;

export const WORKFLOWS: Record<string, WorkflowDef> = {
  pipeline: {
    id: "pipeline",
    title: "Feature pipeline",
    note: "plan → approve → implement → review (loop, cap 3) → release",
    w: 980,
    h: 104,
    nodes: [
      { id: "plan", kind: "agent", title: "Plan", x: 8, y: 20 },
      { id: "approve-plan", kind: "gate", title: "Approve plan", x: 170, y: 20 },
      { id: "implement", kind: "agent", title: "Implement", x: 332, y: 20 },
      { id: "review", kind: "review", title: "Review", x: 494, y: 20 },
      { id: "release", kind: "agent", title: "Release", x: 656, y: 20 },
      { id: "done", kind: "end", title: "Done", x: 818, y: 20 },
    ],
    edges: [
      { from: "plan", to: "approve-plan", on: "done" },
      { from: "approve-plan", to: "implement", on: "approved" },
      { from: "implement", to: "review", on: "done" },
      { from: "review", to: "release", on: "approved" },
      { from: "release", to: "done", on: "done" },
      { from: "review", to: "implement", on: "changes_requested", loop: { cap: 3, node: "implement" }, arc: 62 },
    ],
  },
  "work-outline": {
    id: "work-outline",
    title: "Work Outline coordinator",
    note: "One coordinator chat stays open; workers fan out; each branch ends in a Ready-to-merge gate",
    w: 960,
    h: 270,
    nodes: [
      { id: "coord", kind: "agent", title: "Coordinator", x: 8, y: 100, note: "stays open" },
      { id: "w-a", kind: "agent", title: "d6-display-tools", x: 210, y: 14 },
      { id: "w-b", kind: "agent", title: "docs-sweep", x: 210, y: 100 },
      { id: "w-c", kind: "agent", title: "fix-slash-focus", x: 210, y: 186 },
      { id: "g-a", kind: "gate", title: "Ready to merge", x: 420, y: 14 },
      { id: "g-b", kind: "gate", title: "Ready to merge", x: 420, y: 100 },
      { id: "g-c", kind: "gate", title: "Ready to merge", x: 420, y: 186 },
      { id: "release", kind: "agent", title: "Merge + release", x: 630, y: 100 },
      { id: "done", kind: "end", title: "Done", x: 800, y: 100 },
    ],
    edges: [
      { from: "coord", to: "w-a", on: "dispatch" },
      { from: "coord", to: "w-b", on: "dispatch" },
      { from: "coord", to: "w-c", on: "dispatch" },
      { from: "w-a", to: "g-a" },
      { from: "w-b", to: "g-b" },
      { from: "w-c", to: "g-c" },
      { from: "g-a", to: "release", on: "approved" },
      { from: "g-b", to: "release", on: "approved" },
      { from: "g-c", to: "release", on: "approved" },
      { from: "release", to: "done", on: "done" },
      { from: "release", to: "coord", on: "next batch", loop: { cap: 9, node: "coord" }, arc: 0 },
    ],
  },
  bench: {
    id: "bench",
    title: "Nightly benchmark",
    note: "build → warm up → record (disk guard ≥ 50 GB) → analyse",
    w: 820,
    h: 160,
    nodes: [
      { id: "build", kind: "agent", title: "Build apps", x: 8, y: 14 },
      { id: "warm", kind: "agent", title: "Warm up", x: 170, y: 14 },
      { id: "record", kind: "code", title: "Record", x: 332, y: 14, note: "guard ≥ 50 GB" },
      { id: "analyse", kind: "agent", title: "Analyse", x: 494, y: 14 },
      { id: "report", kind: "end", title: "Report", x: 656, y: 14 },
      { id: "stopped", kind: "end", title: "Stopped safely", x: 332, y: 100 },
    ],
    edges: [
      { from: "build", to: "warm", on: "done" },
      { from: "warm", to: "record", on: "done" },
      { from: "record", to: "analyse", on: "done" },
      { from: "analyse", to: "report", on: "done" },
      { from: "record", to: "stopped", on: "disk_guard" },
    ],
  },
};
export const SIDE_WORKFLOWS = ["pipeline", "work-outline", "bench"] as const;
