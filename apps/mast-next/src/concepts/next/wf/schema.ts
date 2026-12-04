/** D1 workflow file (version 1): types, presets, validation and layout. Pure functions, no React. */
export type Kind = "agent" | "gate" | "review" | "code" | "fanout" | "wait" | "end";
export const KINDS: Kind[] = ["agent", "gate", "review", "code", "fanout", "wait", "end"];
export interface NodeF {
  kind: Kind;
  title: string;
  note?: string;
  outcomes?: string[];
  harness?: string;
  model?: string;
  prompt?: string;
  perm?: "safe" | "auto" | "manual";
  stayOpen?: boolean;
  workspace?: string;
  ask?: { kind: string; text: string; options?: { id: string; label: string }[]; priority?: string };
  /** Proposed extension: who may approve a gate, and whether it is destructive (two presses). */
  approve?: { by: string; destructive?: boolean };
  timeout?: { after: string; outcome: string };
  stateIn?: string[];
  stateOut?: string[];
  reviewer?: { type: string; harness?: string; model?: string; skill?: string };
  target?: string;
  open?: string[];
  done?: string;
  assist?: { harness: string; model: string };
  over?: string;
  as?: string;
  concurrency?: number;
  body?: { entry: string };
  join?: unknown;
  until?: unknown;
  result?: string;
  retry?: unknown;
  records?: string;
  /** Compact-lane title, a second line, and the kind of touchpoint (where Michael acts): approve, choose, ask, review, handoff, answer. */
  short?: string;
  sub?: string;
  tp?: string;
  /** The workflow decides the Board and the Graph. A step with `board` is a Board column; `inputs` say what its evidence tab shows; `when` makes a step optional per item; `side` marks a gate hanging off a step; `makes` says the step creates a PR. */
  board?: { col: string; group?: string; done?: string; need?: string; work?: string };
  inputs?: string[];
  act?: string;
  when?: { flag: string; text: string };
  side?: boolean;
  makes?: string;
}
/** A loop edge either has a cap, or is open-ended (a person is in the loop, e.g. the Human Doc questions). */
export interface EdgeF {
  from: string;
  on: string;
  to: string;
  loop?: { cap?: number; onCap?: string; open?: boolean };
}
export type Pt = [number, number];
/** Hand-tuned drawing for a preset whose shape is not a chain: an orchestrator hub, side loops, parallel ticket lanes. Geometry only; the graph itself stays in nodes and edges. */
export interface CanvasHints {
  band: { x: number; y: number; w: number; h: number; title: string; lines: string[] };
  frames: { id: string; title: string; sub?: string; x: number; y: number; w: number; h: number; cls?: string }[];
  spokes: { frame: string; x: number; label?: boolean }[];
  at: Record<string, { x: number; y: number; w: number; h: number }>;
  lane: {
    x: number;
    y: number;
    pitch: number;
    w: number;
    nodes: Record<string, { dy: number; h: number; dx?: number; w?: number }>;
    lanes: { id: string; title: string; ui?: boolean; dep?: string }[];
  };
  docs: { id: string; title: string; note: string; x: number; y: number; w: number; h: number; art?: boolean }[];
  links: { from: string; to: string; mode: "read" | "write" | "both"; pts: Pt[]; title: string }[];
  edges: Record<string, { pts: Pt[]; label?: { t: string; x: number; y: number } }>;
}
export interface TriggerF {
  kind: "manual" | "linear" | "ticket" | "schedule" | "webhook" | "queue" | "github" | "list" | "none";
  source?: string;
  cron?: string;
  into?: string;
  maxParallel?: number;
  label?: string;
}
export interface WfFile {
  /** Template and version this file was copied from; a changed version means an older copy is stale. */ template?: string;
  canvas?: CanvasHints;
  /** What the orchestrator band says. */ orchestrator?: string;
  /** Documents beside the first steps: a name, a note, and the step that reads or writes it. */ docs?: {
    id: string;
    title: string;
    note: string;
    step: string;
    mode: "read" | "write" | "both";
    art?: boolean;
  }[];
  version: 1;
  name: string;
  title: string;
  trigger: TriggerF;
  state?: Record<string, { type: string; merge: string; scope?: string }>;
  limits?: Record<string, number>;
  start: string;
  nodes: Record<string, NodeF>;
  edges: EdgeF[];
}

export const DEFAULT_OUTCOMES: Record<Kind, string[]> = {
  agent: ["done"],
  gate: ["approved", "rejected"],
  review: ["approved", "changes_requested"],
  code: ["done", "abandoned"],
  fanout: ["joined", "partial"],
  wait: ["fired", "timeout"],
  end: [],
};
export const outcomesOf = (n: NodeF) => (n.kind === "end" ? [] : (n.outcomes ?? DEFAULT_OUTCOMES[n.kind]));
export const serialize = (f: WfFile) => JSON.stringify(f, null, 2) + "\n";

/* ---------- presets (D1 examples, shortened where the original was long) ---------- */
const P = (o: object) => o as WfFile;
/** Move everything except the orchestrator band up (or down) by dy pixels. */
function shiftCanvas(f: WfFile, dy: number): WfFile {
  const c = f.canvas;
  if (!c) return f;
  const mv = (p: Pt): Pt => [p[0], p[1] + dy];
  c.frames.forEach((x) => {
    x.y += dy;
  });
  Object.values(c.at).forEach((x) => {
    x.y += dy;
  });
  c.lane.y += dy;
  c.docs.forEach((x) => {
    x.y += dy;
  });
  c.links.forEach((l) => {
    l.pts = l.pts.map(mv);
  });
  Object.values(c.edges).forEach((e) => {
    e.pts = e.pts.map(mv);
    if (e.label) e.label.y += dy;
  });
  return f;
}
export const PRESETS: { id: string; name: string; blurb: string; file: WfFile }[] = [
  {
    id: "cofactr-project",
    name: "Cofactr project",
    blurb:
      "Your Cofactr project flow. An orchestrator supervises Planning and one lane per ticket. You decide at: approve plan, choose design, row asks, Open PR, review and merge.",
    file: P({
      version: 1,
      name: "cofactr-project",
      template: "cofactr-project@5",
      title: "Cofactr project",
      trigger: { kind: "linear", source: "Warehouse dashboard display critical info", into: "project" },
      state: { project: { type: "json", merge: "setOnce" }, tickets: { type: "list", merge: "replace" } },
      start: "planning",
      nodes: {
        planning: {
          kind: "agent",
          title: "Planning",
          short: "Planning",
          sub: "project-planner skill",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt:
            "Read the Human Doc. Keep a plan artifact and a decision sheet. Put product questions in the Human Doc’s “Open questions (planning agent)” block; Michael answers there in Linear. At the start of each chat, fold new answers into the plan, publish a revision and sync the Planning Specification. After approval, create the Linear tickets and report their IDs in dependency order.",
          outcomes: ["plan_ready", "has_questions"],
        },
        "answer-questions": {
          kind: "gate",
          title: "Answer the Human Doc questions",
          short: "Answer questions",
          tp: "answer",
          ask: { kind: "answer", text: "Answer the “Open questions (planning agent)” block in the Human Doc, in Linear." },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        "approve-plan": {
          kind: "gate",
          title: "Approve plan and create tickets?",
          short: "Approve plan",
          tp: "approve",
          ask: { kind: "approve", text: "Approve plan and create tickets?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        tickets: {
          kind: "fanout",
          title: "Tickets",
          note: "One child item per Linear ticket, “<ID> <title>”. Tickets follow their dependencies; independent ones run in parallel.",
          over: "tickets",
          as: "ticket",
          concurrency: 4,
          body: { entry: "design" },
          outcomes: ["all_merged"],
        },
        design: {
          kind: "agent",
          title: "Design (UI tickets only)",
          short: "Design loop",
          sub: "Storybook design loop",
          when: { flag: "ui", text: "UI tickets" },
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt:
            "Only for tickets with UI decisions, before that ticket is built. Run the Storybook design loop. Undecided choices go to Michael as a “choose” with an options artifact.",
          outcomes: ["designed", "no_ui"],
        },
        "choose-design": {
          kind: "gate",
          title: "Choose a design",
          short: "Choose design",
          tp: "choose",
          when: { flag: "ui", text: "UI tickets" },
          inputs: ["options"],
          board: { col: "Design", group: "Choosing a design", done: "Chosen", need: "Choose a design" },
          ask: {
            kind: "choose",
            text: "Choose a design: <TITLE> (<ID>)",
            options: [
              { id: "a", label: "Mock A" },
              { id: "b", label: "Mock B" },
            ],
          },
          approve: { by: "you" },
          outcomes: ["chosen"],
        },
        implement: {
          kind: "agent",
          title: "Build the ticket",
          short: "Build",
          sub: "implement-ticket",
          board: { col: "Build", group: "Building", work: "Building", done: "Built" },
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt:
            "Run implement-ticket against the decided sheet rows only. A needed but undecided row raises an ask to Michael and pauses this ticket. Commit and push without asking.",
          outcomes: ["pushed", "needs_row"],
        },
        "ask-row": {
          kind: "gate",
          title: "Answer a row ask",
          short: "Row ask?",
          tp: "ask",
          side: true,
          inputs: ["row"],
          ask: {
            kind: "ask",
            text: "A needed sheet row is undecided. Decide it.",
            options: [
              { id: "cases", label: "Cases" },
              { id: "each", label: "Each" },
            ],
          },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        "ask-pr": {
          kind: "gate",
          title: "Open PR: <ID>?",
          short: "Open PR?",
          tp: "approve",
          inputs: ["diff", "tests"],
          act: "Open draft PR",
          board: { col: "Open PR?", group: "Open PR", done: "Draft PR #{pr}", need: "OK to open a PR?" },
          ask: { kind: "approve", text: "Open PR: <ID>?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        "open-pr": {
          kind: "agent",
          title: "Open a draft PR",
          short: "Draft PR",
          sub: "screenshots for UI",
          makes: "pr",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          prompt: "Open a draft PR. For UI PRs, attach headless screenshots of each UI state.",
          outcomes: ["opened"],
        },
        review: {
          kind: "review",
          title: "Ready for review: <PR>",
          short: "Review",
          tp: "review",
          inputs: ["work", "diff", "tests"],
          board: { col: "Review", group: "In review", done: "Approved", need: "Needs your review" },
          reviewer: { type: "agent-then-human" },
          ask: { kind: "review", text: "Ready for review: <PR>" },
          outcomes: ["approved", "changes_requested"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge: <PR>",
          short: "Merge",
          tp: "handoff",
          inputs: ["diff", "ci"],
          act: "Merge",
          board: { col: "Merge", group: "Ready to merge", done: "Merged", need: "Ready to merge" },
          ask: { kind: "handoff", text: "Ready to merge: <PR>. Approved and CI is green. You merge; the worker never does." },
          approve: { by: "you" },
          outcomes: ["merged"],
        },
        "ticket-done": { kind: "end", title: "Ticket merged", short: "Merged", result: "success" },
        done: { kind: "end", title: "All tickets merged", short: "All tickets merged", result: "success" },
      },
      edges: [
        { from: "planning", on: "plan_ready", to: "approve-plan" },
        { from: "planning", on: "has_questions", to: "answer-questions" },
        { from: "answer-questions", on: "answered", to: "planning", loop: { open: true } },
        { from: "approve-plan", on: "approved", to: "tickets" },
        { from: "tickets", on: "all_merged", to: "done" },
        { from: "design", on: "designed", to: "choose-design" },
        { from: "design", on: "no_ui", to: "implement" },
        { from: "choose-design", on: "chosen", to: "implement" },
        { from: "implement", on: "pushed", to: "ask-pr" },
        { from: "implement", on: "needs_row", to: "ask-row" },
        { from: "ask-row", on: "answered", to: "implement", loop: { open: true } },
        { from: "ask-pr", on: "approved", to: "open-pr" },
        { from: "open-pr", on: "opened", to: "review" },
        { from: "review", on: "approved", to: "ready" },
        { from: "review", on: "changes_requested", to: "implement", loop: { open: true } },
        { from: "ready", on: "merged", to: "ticket-done" },
      ],
      docs: [
        { id: "doc-human", title: "Human Doc", note: "Your brief · “Open questions (planning agent)”", step: "planning", mode: "both" },
        {
          id: "doc-spec",
          title: "Planning Specification",
          note: "Written by the agent, synced with the plan",
          step: "planning",
          mode: "write",
        },
        {
          id: "art-plan",
          title: "Plan + decision sheet",
          note: "Artifact · workers read decided rows only",
          step: "approve-plan",
          mode: "write",
          art: true,
        },
      ],
      orchestrator: "Orchestrator: watching, never approves for you",
    }),
  },
  {
    id: "github-issues",
    name: "GitHub issues project",
    blurb: "Issues with a label become work items. You review the branch, then the agent opens a ready PR; CI must pass before you merge.",
    file: P({
      version: 1,
      name: "github-issues",
      template: "github-issues@1",
      title: "GitHub issues project",
      trigger: { kind: "github", source: "cofactr/supplier-portal", label: "agent-ready", into: "project" },
      orchestrator: "Orchestrator: watching, never approves for you",
      start: "issues",
      nodes: {
        issues: {
          kind: "fanout",
          title: "Issues",
          note: "One work item per open issue with the label “agent-ready”. Items run in parallel.",
          over: "issues",
          as: "issue",
          concurrency: 4,
          body: { entry: "implement" },
          outcomes: ["all_merged"],
        },
        implement: {
          kind: "agent",
          title: "Build the issue",
          short: "Build",
          sub: "implement-issue",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          board: { col: "Build", group: "Building", work: "Building", done: "Built" },
          prompt: "Implement the issue on a branch. Commit and push without asking.",
          outcomes: ["pushed"],
        },
        "review-branch": {
          kind: "review",
          title: "Review the branch: <ID>",
          short: "Review branch",
          tp: "review",
          inputs: ["work", "diff", "tests"],
          board: { col: "Review branch", group: "Branch review", done: "Approved", need: "Review the branch" },
          reviewer: { type: "human" },
          ask: { kind: "review", text: "Review the branch: <ID>" },
          outcomes: ["approved", "changes_requested"],
        },
        "open-pr": {
          kind: "agent",
          title: "Open a ready PR",
          short: "Ready PR",
          sub: "not a draft",
          makes: "pr",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          prompt: "Open a ready-for-review PR from the approved branch.",
          outcomes: ["opened"],
        },
        ci: {
          kind: "agent",
          title: "Wait for CI",
          short: "CI",
          sub: "build, tests, lint",
          board: { col: "CI", group: "CI running", work: "CI running", done: "CI green" },
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          prompt: "Wait for the CI checks. A failure goes back to the build.",
          outcomes: ["passed", "failed"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge: <PR>",
          short: "Merge",
          tp: "handoff",
          inputs: ["diff", "ci"],
          act: "Merge",
          board: { col: "Merge", group: "Ready to merge", done: "Merged", need: "Ready to merge" },
          ask: { kind: "handoff", text: "Ready to merge: <PR>. CI is green. You merge; the worker never does." },
          approve: { by: "you" },
          outcomes: ["merged"],
        },
        "item-done": { kind: "end", title: "Issue merged", short: "Merged", result: "success" },
        done: { kind: "end", title: "All issues merged", short: "All issues merged", result: "success" },
      },
      edges: [
        { from: "issues", on: "all_merged", to: "done" },
        { from: "implement", on: "pushed", to: "review-branch" },
        { from: "review-branch", on: "approved", to: "open-pr" },
        { from: "review-branch", on: "changes_requested", to: "implement", loop: { open: true } },
        { from: "open-pr", on: "opened", to: "ci" },
        { from: "ci", on: "passed", to: "ready" },
        { from: "ci", on: "failed", to: "implement", loop: { cap: 3, onCap: "ready" } },
        { from: "ready", on: "merged", to: "item-done" },
      ],
    }),
  },
  {
    id: "mast-dev",
    name: "Mast Dev",
    blurb: "No ticket source. A coordinator chat splits your request into work items; each ends at Ready to merge, then one release step.",
    file: P({
      version: 1,
      name: "mast-dev",
      template: "mast-dev@1",
      title: "Mast Dev",
      trigger: { kind: "none", into: "request" },
      orchestrator: "Mast Dev: stays open, splits your request into work items and merges what is ready",
      start: "coordinator",
      nodes: {
        coordinator: {
          kind: "agent",
          title: "Coordinator",
          short: "Coordinator",
          sub: "stays open",
          stayOpen: true,
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Split the request into work items and start a worker chat on each. Collect their reports.",
          outcomes: ["split"],
        },
        items: {
          kind: "fanout",
          title: "Work items",
          note: "One worker chat per work item. The coordinator creates the items itself.",
          over: "items",
          as: "item",
          concurrency: 3,
          body: { entry: "work" },
          outcomes: ["all_merged"],
        },
        work: {
          kind: "agent",
          title: "Do the work",
          short: "Work",
          sub: "worker chat in a worktree",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          board: { col: "Work", group: "Working", work: "Working", done: "Done" },
          prompt: "Do the work item. Commit on a branch.",
          outcomes: ["done"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge: <ID>",
          short: "Merge",
          tp: "handoff",
          inputs: ["diff", "ci"],
          act: "Merge",
          board: { col: "Merge", group: "Ready to merge", done: "Merged", need: "Ready to merge" },
          ask: { kind: "handoff", text: "Ready to merge: <ID>. Tests pass. You merge; the worker never does." },
          approve: { by: "you" },
          outcomes: ["merged"],
        },
        "item-done": { kind: "end", title: "Item merged", short: "Merged", result: "success" },
        release: {
          kind: "agent",
          title: "Merge and release",
          short: "Release",
          sub: "build, tests, soak, install",
          harness: "claude",
          model: "sonnet",
          perm: "manual",
          prompt: "Build, test, soak and install the merged work.",
          outcomes: ["released"],
        },
        restart: {
          kind: "gate",
          title: "Release is ready to restart",
          short: "Restart",
          tp: "handoff",
          inputs: ["notes"],
          act: "Restart Mast",
          ask: { kind: "handoff", text: "The release is installed. Restart Mast to pick it up." },
          approve: { by: "you" },
          outcomes: ["restarted"],
        },
        done: { kind: "end", title: "Released", short: "Released", result: "success" },
      },
      edges: [
        { from: "coordinator", on: "split", to: "items" },
        { from: "items", on: "all_merged", to: "release" },
        { from: "work", on: "done", to: "ready" },
        { from: "ready", on: "merged", to: "item-done" },
        { from: "release", on: "released", to: "restart" },
        { from: "restart", on: "restarted", to: "done" },
      ],
    }),
  },
  {
    id: "one-off-ticket",
    name: "One-off ticket",
    blurb: "One Linear ticket. A ticket plan, then build, Open PR?, review and merge. No decision sheet.",
    file: P({
      version: 1,
      name: "one-off-ticket",
      template: "one-off-ticket@1",
      title: "One-off ticket",
      trigger: { kind: "ticket", source: "linear", into: "ticket" },
      orchestrator: "Orchestrator: watching, never approves for you",
      start: "plan",
      nodes: {
        plan: {
          kind: "agent",
          title: "Plan the ticket",
          short: "Ticket plan",
          sub: "ticket-planner skill",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Read the ticket and write a short plan.",
          outcomes: ["planned"],
        },
        "approve-plan": {
          kind: "gate",
          title: "Approve the ticket plan?",
          short: "Approve plan",
          tp: "approve",
          inputs: ["plan"],
          ask: { kind: "approve", text: "Approve the ticket plan: <ID>?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        implement: {
          kind: "agent",
          title: "Build the ticket",
          short: "Build",
          sub: "implement-ticket",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "Run implement-ticket. Commit and push without asking.",
          outcomes: ["pushed"],
        },
        "ask-pr": {
          kind: "gate",
          title: "Open PR: <ID>?",
          short: "Open PR?",
          tp: "approve",
          inputs: ["diff", "tests"],
          act: "Open draft PR",
          ask: { kind: "approve", text: "Open PR: <ID>?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        "open-pr": {
          kind: "agent",
          title: "Open a draft PR",
          short: "Draft PR",
          makes: "pr",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          prompt: "Open a draft PR.",
          outcomes: ["opened"],
        },
        review: {
          kind: "review",
          title: "Ready for review: <PR>",
          short: "Review",
          tp: "review",
          inputs: ["work", "diff", "tests"],
          reviewer: { type: "human" },
          ask: { kind: "review", text: "Ready for review: <PR>" },
          outcomes: ["approved", "changes_requested"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge: <PR>",
          short: "Merge",
          tp: "handoff",
          inputs: ["diff", "ci"],
          act: "Merge",
          ask: { kind: "handoff", text: "Ready to merge: <PR>. You merge; the worker never does." },
          approve: { by: "you" },
          outcomes: ["merged"],
        },
        done: { kind: "end", title: "Merged", result: "success" },
      },
      edges: [
        { from: "plan", on: "planned", to: "approve-plan" },
        { from: "approve-plan", on: "approved", to: "implement" },
        { from: "implement", on: "pushed", to: "ask-pr" },
        { from: "ask-pr", on: "approved", to: "open-pr" },
        { from: "open-pr", on: "opened", to: "review" },
        { from: "review", on: "approved", to: "ready" },
        { from: "review", on: "changes_requested", to: "implement", loop: { open: true } },
        { from: "ready", on: "merged", to: "done" },
      ],
    }),
  },
  {
    id: "question",
    name: "Question",
    blurb: "A question you type in. Research, an answer written as a doc, and you mark it answered. Optionally turn it into a ticket.",
    file: P({
      version: 1,
      name: "question",
      template: "question@1",
      title: "Question",
      trigger: { kind: "manual", into: "question" },
      start: "research",
      nodes: {
        research: {
          kind: "agent",
          title: "Research the question",
          short: "Research",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Research the question in the code and docs.",
          outcomes: ["researched"],
        },
        answer: {
          kind: "agent",
          title: "Write the answer as a doc",
          short: "Answer doc",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Write the answer as a short doc with sources.",
          outcomes: ["written"],
        },
        "mark-answered": {
          kind: "gate",
          title: "Mark the question answered?",
          short: "Mark answered",
          tp: "handoff",
          inputs: ["doc"],
          act: "Mark answered",
          ask: { kind: "handoff", text: "Mark the question answered?" },
          approve: { by: "you" },
          outcomes: ["answered", "ticket"],
        },
        "make-ticket": {
          kind: "agent",
          title: "Turn it into a ticket",
          short: "Ticket",
          harness: "claude",
          model: "sonnet",
          perm: "manual",
          prompt: "Create a Linear ticket from the answer.",
          outcomes: ["created"],
        },
        done: { kind: "end", title: "Answered", result: "success" },
        ticketed: { kind: "end", title: "Ticket created", result: "success" },
      },
      edges: [
        { from: "research", on: "researched", to: "answer" },
        { from: "answer", on: "written", to: "mark-answered" },
        { from: "mark-answered", on: "answered", to: "done" },
        { from: "mark-answered", on: "ticket", to: "make-ticket" },
        { from: "make-ticket", on: "created", to: "ticketed" },
      ],
    }),
  },
  {
    id: "review-pr",
    name: "Review someone’s PR",
    blurb: "Starts when GitHub asks you to review. An agent reviews; you pick which findings to post. It never approves for you.",
    file: P({
      version: 1,
      name: "review-pr",
      template: "review-pr@1",
      title: "Review someone’s PR",
      trigger: { kind: "github", source: "review requested", label: "review requested", into: "pr" },
      start: "agent-review",
      nodes: {
        "agent-review": {
          kind: "agent",
          title: "Agent code review",
          short: "Agent review",
          sub: "review-pr and code-review skills",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Review the PR with the code-review skill. List findings with file and line.",
          outcomes: ["reviewed"],
        },
        "pick-findings": {
          kind: "review",
          title: "Pick the findings to post",
          short: "Pick findings",
          tp: "review",
          inputs: ["theirpr"],
          reviewer: { type: "agent-then-human" },
          ask: { kind: "review", text: "Pick the findings to post on <PR>" },
          outcomes: ["picked"],
        },
        post: {
          kind: "agent",
          title: "Post the findings to GitHub",
          short: "Post",
          harness: "claude",
          model: "sonnet",
          perm: "manual",
          prompt: "Post the picked findings as review comments.",
          outcomes: ["posted"],
        },
        approve: {
          kind: "gate",
          title: "Approve the PR on GitHub?",
          short: "Approve",
          tp: "handoff",
          inputs: ["theirpr"],
          act: "Approve on GitHub",
          ask: { kind: "handoff", text: "Approve <PR> on GitHub? You press Approve; the agent never does." },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        done: { kind: "end", title: "Reviewed", result: "success" },
      },
      edges: [
        { from: "agent-review", on: "reviewed", to: "pick-findings" },
        { from: "pick-findings", on: "picked", to: "post" },
        { from: "post", on: "posted", to: "approve" },
        { from: "approve", on: "approved", to: "done" },
      ],
    }),
  },
  {
    id: "bug",
    name: "Bug",
    blurb: "A Linear bug. Reproduce, fix, Open PR?, review and merge.",
    file: P({
      version: 1,
      name: "bug",
      template: "bug@1",
      title: "Bug",
      trigger: { kind: "ticket", source: "linear bug", into: "bug" },
      orchestrator: "Orchestrator: watching, never approves for you",
      start: "reproduce",
      nodes: {
        reproduce: {
          kind: "agent",
          title: "Reproduce the bug",
          short: "Reproduce",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Reproduce the bug and write down the steps.",
          outcomes: ["reproduced"],
        },
        fix: {
          kind: "agent",
          title: "Fix the bug",
          short: "Fix",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "Fix the bug with a failing test first.",
          outcomes: ["pushed"],
        },
        "ask-pr": {
          kind: "gate",
          title: "Open PR: <ID>?",
          short: "Open PR?",
          tp: "approve",
          inputs: ["diff", "tests"],
          act: "Open draft PR",
          ask: { kind: "approve", text: "Open PR: <ID>?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        "open-pr": {
          kind: "agent",
          title: "Open a draft PR",
          short: "Draft PR",
          makes: "pr",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          prompt: "Open a draft PR.",
          outcomes: ["opened"],
        },
        review: {
          kind: "review",
          title: "Ready for review: <PR>",
          short: "Review",
          tp: "review",
          inputs: ["work", "diff", "tests"],
          reviewer: { type: "human" },
          ask: { kind: "review", text: "Ready for review: <PR>" },
          outcomes: ["approved", "changes_requested"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge: <PR>",
          short: "Merge",
          tp: "handoff",
          inputs: ["diff", "ci"],
          act: "Merge",
          ask: { kind: "handoff", text: "Ready to merge: <PR>. You merge; the worker never does." },
          approve: { by: "you" },
          outcomes: ["merged"],
        },
        done: { kind: "end", title: "Merged", result: "success" },
      },
      edges: [
        { from: "reproduce", on: "reproduced", to: "fix" },
        { from: "fix", on: "pushed", to: "ask-pr" },
        { from: "ask-pr", on: "approved", to: "open-pr" },
        { from: "open-pr", on: "opened", to: "review" },
        { from: "review", on: "approved", to: "ready" },
        { from: "review", on: "changes_requested", to: "fix", loop: { open: true } },
        { from: "ready", on: "merged", to: "done" },
      ],
    }),
  },
  {
    id: "weekly-update",
    name: "Weekly update",
    blurb: "Every week an agent drafts the project update; you approve it and it is posted.",
    file: P({
      version: 1,
      name: "weekly-update",
      template: "weekly-update@1",
      title: "Weekly update",
      trigger: { kind: "schedule", cron: "0 15 * * 5", into: "update" },
      start: "draft",
      nodes: {
        draft: {
          kind: "agent",
          title: "Draft the project update",
          short: "Draft",
          sub: "project-updater skill",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Draft the update from the work completed since the last one.",
          outcomes: ["drafted"],
        },
        approve: {
          kind: "gate",
          title: "Approve the update?",
          short: "Approve",
          tp: "approve",
          inputs: ["doc"],
          ask: { kind: "approve", text: "Approve the update?" },
          approve: { by: "you" },
          outcomes: ["approved"],
        },
        post: {
          kind: "agent",
          title: "Post the update",
          short: "Post",
          harness: "claude",
          model: "sonnet",
          perm: "manual",
          prompt: "Post the update to the Linear project.",
          outcomes: ["posted"],
        },
        done: { kind: "end", title: "Posted", result: "success" },
      },
      edges: [
        { from: "draft", on: "drafted", to: "approve" },
        { from: "approve", on: "approved", to: "post" },
        { from: "post", on: "posted", to: "done" },
      ],
    }),
  },
  {
    id: "pipeline",
    name: "Pipeline",
    blurb: "Plan, approve, implement, review, release. The feature workflow.",
    file: P({
      version: 1,
      name: "pipeline",
      title: "Feature pipeline",
      trigger: { kind: "ticket", source: "linear", into: "ticket" },
      state: {
        ticket: { type: "json", merge: "setOnce" },
        feedback: { type: "text", merge: "replace" },
        plan: { type: "json", merge: "replace" },
        pr: { type: "json", merge: "replace" },
      },
      start: "plan",
      nodes: {
        plan: {
          kind: "agent",
          title: "Plan",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Plan {{ticket.title}}. Revise if feedback exists: {{feedback}}",
          stateIn: ["ticket", "feedback"],
          stateOut: ["plan"],
          outcomes: ["done"],
        },
        "approve-plan": {
          kind: "gate",
          title: "Approve plan",
          ask: { kind: "approve", text: "Approve the plan for {{ticket.title}}?", priority: "blocking" },
          approve: { by: "you" },
          outcomes: ["approved", "rejected"],
        },
        implement: {
          kind: "agent",
          title: "Implement",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "Implement {{plan}}. Findings so far: {{feedback}}",
          stateOut: ["pr"],
          outcomes: ["pushed"],
        },
        review: {
          kind: "review",
          title: "Code review",
          reviewer: { type: "agent", harness: "claude", model: "sonnet", skill: "code-review" },
          target: "pr",
          outcomes: ["approved", "changes_requested"],
        },
        takeover: {
          kind: "code",
          title: "You take over",
          workspace: "inherit:implement",
          open: ["editor", "terminal"],
          done: "onPush",
          outcomes: ["done", "abandoned"],
        },
        release: {
          kind: "agent",
          title: "Release",
          harness: "claude",
          model: "sonnet",
          perm: "manual",
          prompt: "Build, test, soak and install {{pr.branch}}.",
          outcomes: ["released"],
        },
        done: { kind: "end", title: "Done", result: "success" },
        stuck: { kind: "end", title: "Needs a human", result: "failed" },
      },
      edges: [
        { from: "plan", on: "done", to: "approve-plan" },
        { from: "approve-plan", on: "approved", to: "implement" },
        { from: "approve-plan", on: "rejected", to: "plan", loop: { cap: 3, onCap: "stuck" } },
        { from: "implement", on: "pushed", to: "review" },
        { from: "review", on: "approved", to: "release" },
        { from: "review", on: "changes_requested", to: "implement", loop: { cap: 3, onCap: "takeover" } },
        { from: "takeover", on: "done", to: "review" },
        { from: "takeover", on: "abandoned", to: "stuck" },
        { from: "release", on: "released", to: "done" },
      ],
    }),
  },
  {
    id: "incident",
    name: "Incident / triage",
    blurb: "An alert starts it, an agent sorts it by severity, and a severity 1 pages you.",
    file: P({
      version: 1,
      name: "incident",
      title: "Production incident",
      trigger: { kind: "webhook", source: "alerts", into: "alert" },
      state: { alert: { type: "json", merge: "setOnce" }, cause: { type: "json", merge: "replace" } },
      start: "classify",
      nodes: {
        classify: {
          kind: "agent",
          title: "Classify",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Classify {{alert}} using recent deploys.",
          outcomes: ["sev1", "sev2", "sev3"],
        },
        page: {
          kind: "gate",
          title: "Page you now",
          ask: { kind: "notice", text: "SEV1: {{alert.title}}. Acknowledge.", priority: "blocking" },
          approve: { by: "you" },
          timeout: { after: "10m", outcome: "timeout" },
          outcomes: ["acknowledged", "timeout"],
        },
        hotfix: {
          kind: "code",
          title: "Hotfix in worktree",
          workspace: "new",
          open: ["editor", "terminal"],
          done: "onPush",
          outcomes: ["done", "abandoned"],
        },
        investigate: {
          kind: "agent",
          title: "Investigate",
          harness: "claude",
          model: "opus",
          perm: "safe",
          prompt: "Find the cause of {{alert}} with read-only SQL and logs.",
          stateOut: ["cause"],
          outcomes: ["cause_found", "no_cause"],
        },
        "approve-fix": {
          kind: "gate",
          title: "Approve fix",
          ask: { kind: "approve", text: "Fix for {{cause.summary}}?" },
          approve: { by: "you" },
          outcomes: ["approved", "rejected"],
        },
        fix: {
          kind: "agent",
          title: "Fix and open PR",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "Fix {{cause}} and open a PR.",
          outcomes: ["pushed"],
        },
        "ticket-draft": {
          kind: "agent",
          title: "Ticket draft",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Draft a ticket for {{alert}}.",
          outcomes: ["done"],
        },
        resolved: { kind: "end", title: "Resolved", result: "success" },
        queued: { kind: "end", title: "Queued for Monday", result: "queued" },
        unowned: { kind: "end", title: "Unowned", result: "failed" },
        dropped: { kind: "end", title: "Dropped", result: "cancelled" },
      },
      edges: [
        { from: "classify", on: "sev1", to: "page" },
        { from: "classify", on: "sev2", to: "investigate" },
        { from: "classify", on: "sev3", to: "ticket-draft" },
        { from: "page", on: "acknowledged", to: "hotfix" },
        { from: "page", on: "timeout", to: "unowned" },
        { from: "hotfix", on: "done", to: "resolved" },
        { from: "hotfix", on: "abandoned", to: "dropped" },
        { from: "investigate", on: "cause_found", to: "approve-fix" },
        { from: "investigate", on: "no_cause", to: "page" },
        { from: "approve-fix", on: "approved", to: "fix" },
        { from: "approve-fix", on: "rejected", to: "investigate", loop: { cap: 2, onCap: "page" } },
        { from: "fix", on: "pushed", to: "resolved" },
        { from: "ticket-draft", on: "done", to: "queued" },
      ],
    }),
  },
  {
    id: "linear-queue",
    name: "Linear queue",
    blurb: "One run per Linear ticket: do it, hand it over to merge, and loop back at most twice.",
    file: P({
      version: 1,
      name: "linear-queue",
      title: "Ticket queue",
      trigger: { kind: "queue", source: "linear:team=ENG,state=Todo", maxParallel: 2, into: "ticket" },
      state: { ticket: { type: "json", merge: "setOnce" }, pr: { type: "json", merge: "replace" } },
      start: "do",
      nodes: {
        do: {
          kind: "agent",
          title: "Do the ticket",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "Implement {{ticket.id}}: {{ticket.title}}",
          stateOut: ["pr"],
          outcomes: ["pushed"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge",
          ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },
          approve: { by: "you" },
          outcomes: ["merged", "changes"],
        },
        help: {
          kind: "gate",
          title: "Agent stuck",
          ask: { kind: "ask", text: "Two attempts failed review on {{ticket.id}}. Reply or take over." },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        done: { kind: "end", title: "Done", result: "success" },
      },
      edges: [
        { from: "do", on: "pushed", to: "ready" },
        { from: "ready", on: "merged", to: "done" },
        { from: "ready", on: "changes", to: "do", loop: { cap: 2, onCap: "help" } },
        { from: "help", on: "answered", to: "do" },
      ],
    }),
  },
  {
    id: "code-heavy",
    name: "Code-heavy",
    blurb: "You write the code. Agents prepare the branch, run the checks and review it.",
    file: P({
      version: 1,
      name: "code-heavy",
      title: "I write the code",
      trigger: { kind: "manual", into: "ticket" },
      state: {
        ticket: { type: "json", merge: "setOnce" },
        check: { type: "json", merge: "replace" },
        findings: { type: "list", merge: "append" },
        pr: { type: "json", merge: "replace" },
      },
      start: "prep",
      nodes: {
        prep: {
          kind: "agent",
          title: "Prepare",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          workspace: "worktree",
          prompt: "Create the branch, read {{ticket}}, write NOTES.md with the files and tests involved. No code.",
          outcomes: ["ready"],
        },
        edit: {
          kind: "code",
          title: "You edit",
          workspace: "inherit:prep",
          open: ["editor", "terminal"],
          done: "onPush",
          assist: { harness: "claude", model: "sonnet" },
          outcomes: ["done", "abandoned"],
        },
        check: {
          kind: "agent",
          title: "Run checks",
          harness: "claude",
          model: "sonnet",
          perm: "auto",
          workspace: "inherit:prep",
          prompt: "Run tests and linters. Summarize failures.",
          stateOut: ["check"],
          outcomes: ["pass", "fail"],
        },
        "self-review": {
          kind: "review",
          title: "Review",
          reviewer: { type: "agent", harness: "claude", model: "opus", skill: "code-review" },
          target: "pr",
          stateOut: ["findings"],
          outcomes: ["approved", "changes_requested"],
        },
        help: {
          kind: "gate",
          title: "Checks keep failing",
          ask: { kind: "ask", text: "Checks failed 5 times. Hand to an agent?" },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge",
          ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },
          approve: { by: "you" },
          outcomes: ["merged", "dropped"],
        },
        done: { kind: "end", title: "Done", result: "success" },
        dropped: { kind: "end", title: "Dropped", result: "cancelled" },
      },
      edges: [
        { from: "prep", on: "ready", to: "edit" },
        { from: "edit", on: "done", to: "check" },
        { from: "edit", on: "abandoned", to: "dropped" },
        { from: "check", on: "pass", to: "self-review" },
        { from: "check", on: "fail", to: "edit", loop: { cap: 5, onCap: "help" } },
        { from: "help", on: "answered", to: "edit" },
        { from: "self-review", on: "approved", to: "ready" },
        { from: "self-review", on: "changes_requested", to: "edit", loop: { cap: 3, onCap: "ready" } },
        { from: "ready", on: "merged", to: "done" },
        { from: "ready", on: "dropped", to: "dropped" },
      ],
    }),
  },
  {
    id: "work-outline",
    name: "Work Outline coordinator",
    blurb: "A coordinator splits a request into tasks, one worker handles each, and each ends in Ready to merge. Then it releases.",
    file: P({
      version: 1,
      name: "work-outline",
      title: "Coordinator and workers",
      trigger: { kind: "manual", into: "request" },
      state: {
        request: { type: "text", merge: "setOnce" },
        tasks: { type: "list", merge: "replace" },
        pr: { type: "json", merge: "replace", scope: "branch" },
        results: { type: "list", merge: "append" },
        report: { type: "ref", merge: "replace" },
      },
      limits: { maxConcurrentChats: 3 },
      start: "intake",
      nodes: {
        intake: {
          kind: "agent",
          title: "Split the request",
          harness: "claude",
          model: "opus",
          perm: "safe",
          stayOpen: true,
          prompt: "Split {{request}} into independent tasks with file ownership and done criteria.",
          stateOut: ["tasks"],
          outcomes: ["planned", "needs_info"],
        },
        info: {
          kind: "gate",
          title: "Missing information",
          ask: { kind: "ask", text: "What is missing from the request?" },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        tasks: {
          kind: "fanout",
          title: "One worker per task",
          over: "tasks",
          as: "task",
          concurrency: 3,
          records: "perBranch",
          body: { entry: "implement" },
          outcomes: ["joined", "partial"],
        },
        implement: {
          kind: "agent",
          title: "Implement",
          harness: "codex",
          model: "terra",
          perm: "auto",
          workspace: "worktree",
          prompt: "{{task.brief}}. Push the branch.",
          stateOut: ["pr"],
          outcomes: ["pushed"],
        },
        ready: {
          kind: "gate",
          title: "Ready to merge",
          ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },
          approve: { by: "you" },
          outcomes: ["accepted", "changes", "dropped"],
        },
        "worker-done": { kind: "end", title: "Accepted", result: "success" },
        "worker-dropped": { kind: "end", title: "Dropped", result: "cancelled" },
        release: {
          kind: "agent",
          title: "Release",
          harness: "claude",
          model: "opus",
          perm: "manual",
          prompt: "Merge the accepted branches in {{results}}, run tests, build, install.",
          stateOut: ["report"],
          outcomes: ["released", "tests_failed"],
        },
        fix: {
          kind: "agent",
          title: "Fix failing tests",
          harness: "codex",
          model: "terra",
          perm: "auto",
          prompt: "Fix what {{report}} lists.",
          outcomes: ["fixed"],
        },
        "release-help": {
          kind: "gate",
          title: "Release stuck",
          ask: { kind: "ask", text: "Release failed twice. Direction?" },
          approve: { by: "you" },
          outcomes: ["answered"],
        },
        verify: {
          kind: "gate",
          title: "Restart and test",
          ask: { kind: "approve", text: "Restart and try the new release." },
          approve: { by: "you" },
          outcomes: ["approved", "rejected"],
        },
        done: { kind: "end", title: "Done", result: "success" },
        failed: { kind: "end", title: "Rolled back", result: "failed" },
      },
      edges: [
        { from: "intake", on: "planned", to: "tasks" },
        { from: "intake", on: "needs_info", to: "info" },
        { from: "info", on: "answered", to: "intake", loop: { cap: 3, onCap: "failed" } },
        { from: "tasks", on: "joined", to: "release" },
        { from: "tasks", on: "partial", to: "release" },
        { from: "implement", on: "pushed", to: "ready" },
        { from: "ready", on: "accepted", to: "worker-done" },
        { from: "ready", on: "changes", to: "implement", loop: { cap: 3, onCap: "worker-dropped" } },
        { from: "ready", on: "dropped", to: "worker-dropped" },
        { from: "release", on: "released", to: "verify" },
        { from: "release", on: "tests_failed", to: "fix" },
        { from: "fix", on: "fixed", to: "release", loop: { cap: 2, onCap: "release-help" } },
        { from: "release-help", on: "answered", to: "release" },
        { from: "verify", on: "approved", to: "done" },
        { from: "verify", on: "rejected", to: "failed" },
      ],
    }),
  },
  {
    id: "blank",
    name: "Blank",
    blurb: "One agent step and an end. Add steps from the toolbar.",
    file: P({
      version: 1,
      name: "blank",
      title: "New workflow",
      trigger: { kind: "manual", into: "input" },
      state: { input: { type: "text", merge: "setOnce" } },
      start: "start",
      nodes: {
        start: {
          kind: "agent",
          title: "Start",
          harness: "claude",
          model: "sonnet",
          perm: "safe",
          prompt: "Do {{input}}.",
          outcomes: ["done"],
        },
        done: { kind: "end", title: "Done", result: "success" },
      },
      edges: [{ from: "start", on: "done", to: "done" }],
    }),
  },
];

export const newNode = (kind: Kind, n: number): NodeF =>
  ({
    agent: {
      kind,
      title: `Agent ${n}`,
      harness: "claude",
      model: "sonnet",
      perm: "safe" as const,
      prompt: "Do {{input}}.",
      outcomes: ["done"],
    },
    gate: {
      kind,
      title: `Gate ${n}`,
      ask: { kind: "approve", text: "Approve?" },
      approve: { by: "you" },
      outcomes: ["approved", "rejected"],
    },
    review: {
      kind,
      title: `Review ${n}`,
      reviewer: { type: "agent", harness: "claude", model: "sonnet", skill: "code-review" },
      outcomes: ["approved", "changes_requested"],
    },
    code: { kind, title: `You edit ${n}`, open: ["editor", "terminal"], done: "onPush", outcomes: ["done", "abandoned"] },
    fanout: { kind, title: `Repeat for each item ${n}`, over: "items", as: "item", concurrency: 3, outcomes: ["joined", "partial"] },
    wait: { kind, title: `Wait ${n}`, until: { duration: "5m" }, outcomes: ["fired", "timeout"] },
    end: { kind, title: `End ${n}`, result: "success" },
  })[kind];

/* ---------- validation (the same rules the runner would apply) ---------- */
export interface Problem {
  id: string;
  sev: "error" | "warn";
  msg: string;
  node?: string;
  out?: string;
  edge?: number;
  cycle?: string[];
}
export function validate(f: WfFile): Problem[] {
  const out: Problem[] = [];
  const ids = Object.keys(f.nodes);
  const has = (i: string) => i in f.nodes;
  let n = 0;
  const P = (sev: Problem["sev"], msg: string, extra: Partial<Problem> = {}) => out.push({ id: `p${n++}`, sev, msg, ...extra });
  const T = (i: string) => f.nodes[i]?.title ?? i;
  if (!has(f.start)) P("error", `The first step “${f.start}” does not exist`);
  else if (f.nodes[f.start].kind === "end") P("error", "The first step cannot be an end", { node: f.start });
  f.edges.forEach((e, i) => {
    if (!has(e.from)) return P("error", `Arrow ${i + 1} starts at a step that does not exist (“${e.from}”)`, { edge: i });
    if (!has(e.to))
      return P("error", `An arrow from “${T(e.from)}” points at a step that does not exist (“${e.to}”)`, {
        edge: i,
        node: e.from,
        out: e.on,
      });
    if (!outcomesOf(f.nodes[e.from]).includes(e.on))
      P("error", `“${T(e.from)}” has no outcome called “${e.on}”`, { edge: i, node: e.from, out: e.on });
    if (e.loop && !e.loop.open) {
      if (!(e.loop.cap != null && e.loop.cap >= 1 && e.loop.cap <= 20))
        P("error", `The loop after “${T(e.from)}” needs a cap from 1 to 20`, { edge: i, node: e.from, out: e.on });
      if (!has(e.loop.onCap ?? ""))
        P("error", `The loop after “${T(e.from)}” needs a step to go to when the cap runs out`, { edge: i, node: e.from, out: e.on });
      else if (e.loop.onCap === e.to)
        P("error", `The loop after “${T(e.from)}” must go somewhere different when the cap runs out`, { edge: i, node: e.from, out: e.on });
    }
  });
  for (const id of ids) {
    const nd = f.nodes[id];
    for (const o of outcomesOf(nd)) {
      const c = f.edges.filter((e) => e.from === id && e.on === o).length;
      if (c === 0) P("error", `“${T(id)}”: when it ends “${o}”, there is nowhere to go`, { node: id, out: o });
      else if (c > 1) P("error", `“${T(id)}”: “${o}” has ${c} arrows, and it needs exactly one`, { node: id, out: o });
    }
  }
  // loop rule: without the capped edges the graph must be acyclic
  const adj: Record<string, { to: string; i: number }[]> = {};
  f.edges.forEach((e, i) => {
    if (!e.loop && has(e.from) && has(e.to)) (adj[e.from] ??= []).push({ to: e.to, i });
  });
  const seen = new Set<string>(),
    stack: string[] = [],
    on = new Set<string>(),
    reported = new Set<string>();
  const dfs = (u: string) => {
    seen.add(u);
    on.add(u);
    stack.push(u);
    for (const { to, i } of adj[u] ?? []) {
      if (on.has(to)) {
        const cyc = stack.slice(stack.indexOf(to));
        const key = [...cyc].sort().join();
        if (!reported.has(key)) {
          reported.add(key);
          P("error", `Loop ${[...cyc, to].map(T).join(" → ")} has no cap. Mark one arrow as a capped loop.`, {
            node: u,
            edge: i,
            cycle: cyc,
          });
        }
      } else if (!seen.has(to)) dfs(to);
    }
    stack.pop();
    on.delete(u);
  };
  for (const id of ids) if (!seen.has(id)) dfs(id);
  // loop edges on no cycle, and unreachable nodes
  const next = (u: string) =>
    [
      ...f.edges.filter((e) => e.from === u).flatMap((e) => [e.to, ...(e.loop?.onCap ? [e.loop.onCap] : [])]),
      ...(f.nodes[u]?.kind === "fanout" && f.nodes[u].body ? [f.nodes[u].body!.entry] : []),
    ].filter(has);
  const reach = (s: string) => {
    const r = new Set<string>([s]);
    const q = [s];
    while (q.length)
      for (const v of next(q.pop()!))
        if (!r.has(v)) {
          r.add(v);
          q.push(v);
        }
    return r;
  };
  f.edges.forEach((e, i) => {
    if (
      e.loop &&
      !e.loop.open &&
      has(e.from) &&
      has(e.to) &&
      !reach(e.to).has(e.from) &&
      !(has(e.loop.onCap ?? "") && reach(e.loop.onCap!).has(e.from))
    )
      P("warn", `The loop after “${T(e.from)}” does not lead back to an earlier step`, { edge: i, node: e.from, out: e.on });
  });
  if (has(f.start)) {
    const r = reach(f.start);
    for (const id of ids) if (!r.has(id)) P("warn", `“${T(id)}” cannot be reached from the first step`, { node: id });
  }
  // templates and gates
  const roots = new Set([
    ...Object.keys(f.state ?? {}),
    ...(f.trigger.into ? [f.trigger.into] : []),
    ...Object.values(f.nodes).flatMap((x) => (x.as ? [x.as] : [])),
  ]);
  for (const id of ids) {
    const nd = f.nodes[id];
    for (const m of (nd.prompt ?? "").matchAll(/\{\{\s*([\w-]+)[^}]*\}\}/g))
      if (!roots.has(m[1])) P("warn", `“${T(id)}” uses {{${m[1]}}}, which is not a known value`, { node: id });
    if (nd.kind === "agent" && !nd.prompt?.trim()) P("warn", `“${T(id)}” has no instructions`, { node: id });
    if (nd.kind === "gate" && nd.approve?.by !== undefined && nd.approve.by !== "you" && nd.approve.destructive)
      P("error", `“${T(id)}” is destructive: a rule cannot approve it, so it needs two presses from you`, { node: id });
  }
  return out;
}

/* ---------- layout ---------- */
export const NW = 176,
  ROW = 17,
  HEAD = 30;
export const nodeH = (n: NodeF) => HEAD + Math.max(1, outcomesOf(n).length) * ROW + 6;
export function autoLayout(f: WfFile): Record<string, { x: number; y: number }> {
  const lvl: Record<string, number> = {};
  const q: string[] = [];
  if (f.nodes[f.start]) {
    lvl[f.start] = 0;
    q.push(f.start);
  }
  while (q.length) {
    const u = q.shift()!;
    for (const e of f.edges.filter((x) => x.from === u && !x.loop))
      if (e.to in f.nodes && !(e.to in lvl)) {
        lvl[e.to] = lvl[u] + 1;
        q.push(e.to);
      }
  }
  let mx = Math.max(0, ...Object.values(lvl));
  for (const id of Object.keys(f.nodes)) if (!(id in lvl)) lvl[id] = ++mx;
  const col: Record<number, number> = {};
  const pos: Record<string, { x: number; y: number }> = {};
  for (const id of Object.keys(f.nodes)) {
    const l = lvl[id];
    const r = (col[l] = (col[l] ?? -1) + 1);
    pos[id] = { x: 250 + l * 250, y: 50 + r * 150 };
  }
  return pos;
}
