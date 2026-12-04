import {
  ASK_PLAN,
  initialWorld,
  type Agent,
  type Ask,
  type DeckStep,
  type NS,
  type Panel,
  type Run,
  type World,
  applyResolve,
} from "./world";
import { TAB, type TabSpec } from "./ctrl";
import { WORKFLOWS } from "./workflows";

export interface Step {
  cap: string;
  ms?: number;
  tab?: TabSpec;
  label?: string;
  do?: (w: World) => void;
  gate?: { ask: (w: World) => string; auto: string; next?: Record<string, string>; on?: (w: World, key: string) => void };
}
export interface Chapter {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  tab: TabSpec;
  intro: string;
  setup: (w: World) => void;
  steps: Step[];
}

/* ---------- helpers ---------- */
const run = (w: World, id: string) => w.runs[id];
const setNs = (r: Run, id: string, s: NS) => {
  r.ns[id] = s;
  if (s === "running" || s === "waiting") r.cur = id;
};
const put = (r: Run, p: Panel) => {
  const i = r.panels.findIndex((x) => x.id === p.id);
  if (i >= 0) r.panels[i] = p;
  else r.panels.push(p);
};
const ag = (w: World, id: string) => w.agents.find((a) => a.id === id) as Agent;
const addAgent = (w: World, a: Partial<Agent> & Pick<Agent, "id" | "name" | "hue" | "state" | "verb">) => {
  if (!w.agents.some((x) => x.id === a.id))
    w.agents.push({
      perm: "auto",
      model: "Terra",
      win: 1,
      tools: ["t-mast"],
      used: [],
      subs: [],
      conv: [],
      started: "just now",
      calls: 0,
      syn: true,
      ...a,
    });
};
const addAsk = (w: World, a: Ask) => {
  if (!w.asks.some((x) => x.id === a.id)) w.asks.unshift(a);
};
const newRun = (w: World, id: string, wf: string, title: string): Run => {
  const ns: Record<string, NS> = {};
  WORKFLOWS[wf].nodes.forEach((n) => {
    ns[n.id] = "pending";
  });
  const r: Run = { id, wf, title, state: "running", ns, cur: null, loops: {}, panels: [], started: "14:02", elapsed: "0 m" };
  w.runs[id] = r;
  return r;
};
const base = (_w: World) => {};
const deck = (steps: [string, string, DeckStep["state"], string?, string?][]): DeckStep[] =>
  steps.map(([id, title, state, dur, log]) => ({
    id,
    title,
    icon: id === "build" ? "cube" : id === "tests" ? "check" : id === "soak" ? "chart" : id === "install" ? "file" : "play",
    state,
    dur,
    log,
  }));
const ask = (
  id: string,
  title: string,
  detail: string,
  owner: string,
  kind: Ask["kind"],
  options: Ask["options"],
  extra: Partial<Ask> = {},
): Ask => ({ id, kind, title, detail, owner, age: "now", options, ...extra });

/* ---------- 1. Morning status ---------- */
const morning: Chapter = {
  id: "morning",
  title: "Morning status",
  icon: "sun",
  blurb: "Open the app; the Now board answers “status?” without a model turn.",
  tab: TAB.now,
  intro: "Press play to see how the app answers “status?”.",
  setup: (w) => {
    base(w);
  },
  steps: [
    {
      cap: "When you open the app, the status line already answers “status?”. No model has to run.",
      ms: 3200,
      tab: TAB.now,
      do: (w) => {
        w.spot = "status";
      },
    },
    {
      cap: "Release 123 is built, tested (2860/2860), soaked and installed. Ready to restart.",
      ms: 3000,
      do: (w) => {
        w.spot = "release";
      },
    },
    {
      cap: "2 asks are waiting for you. Nothing else needs you.",
      ms: 3000,
      do: (w) => {
        w.spot = "asks";
      },
    },
    {
      cap: "3 workers are working, 2 are waiting on you and 1 is idle. Each one shows what it is doing right now.",
      ms: 3200,
      do: (w) => {
        w.spot = "agents";
      },
    },
    {
      cap: "Disk: 139 GB free, back above the 50 GB guard after last night.",
      ms: 2800,
      do: (w) => {
        w.spot = "disk";
      },
    },
    {
      cap: "Zoom into the coordinator to see its sub-agents and the tools it uses.",
      ms: 3400,
      do: (w) => {
        w.spot = "zoom:a-coord";
      },
    },
    {
      cap: "That is the morning check. Click anything to try it.",
      ms: 2200,
      do: (w) => {
        w.spot = null;
      },
    },
  ],
};

/* ---------- 2. Ship a feature with a workflow ---------- */
const PIPE = "r-pipe";
const pipeSetup = (w: World) => {
  base(w);
  const r = newRun(w, PIPE, "pipeline", "pipeline · chat-proto showcase");
  r.state = "queued";
};
const reviewAsk = (w: World) => `q-review-${(run(w, PIPE).loops.review ?? 0) + 1}`;
const pipeline: Chapter = {
  id: "pipeline",
  title: "Ship a feature with a workflow",
  icon: "branch",
  blurb: "The pipeline preset: plan, approve, implement, review with a loop, release.",
  tab: TAB.run(PIPE, "pipeline · run 14"),
  intro: "One workflow run from start to finish, using the D6 display cards as the example feature.",
  setup: pipeSetup,
  steps: [
    {
      cap: "This run follows the feature workflow. Every step says where it goes next.",
      ms: 2800,
      tab: TAB.run(PIPE, "pipeline · run 14"),
      do: (w) => {
        const r = run(w, PIPE);
        r.state = "running";
        setNs(r, "plan", "running");
        put(r, {
          k: "agent",
          id: "p-plan",
          node: "plan",
          title: "Plan",
          verbs: ["Reading", "Outlining", "Sorting"],
          state: "working",
          hue: "clover",
        });
        addAgent(w, {
          id: "a-plan",
          name: "plan (pipeline)",
          hue: "clover",
          state: "working",
          verb: "Outlining the plan",
          node: "plan",
          model: "Opus",
          trig: "trg-you",
        });
      },
    },
    {
      cap: "The plan is ready. “Approve plan” is a Required Action, so it also appears in Needs you.",
      ms: 3000,
      do: (w) => {
        const r = run(w, PIPE);
        setNs(r, "plan", "done");
        setNs(r, "approve-plan", "waiting");
        r.state = "waiting";
        put(r, {
          k: "agent",
          id: "p-plan",
          node: "plan",
          title: "Plan",
          verbs: [],
          state: "done",
          hue: "clover",
          summary: "Shell, Now board, deck cards, showcase mode. Five chapters.",
        });
        put(r, { k: "gate", id: "p-gate", node: "approve-plan", ask: "q-plan", title: "Approve plan", detail: ASK_PLAN.detail });
        addAsk(w, ASK_PLAN);
        const a = ag(w, "a-plan");
        a.state = "needs";
        a.verb = "Needs your answer";
        a.ask = "q-plan";
      },
    },
    {
      cap: "You approve the plan. A destructive approval would need two presses, unless a rule you wrote covers it.",
      ms: 2600,
      gate: {
        ask: () => "q-plan",
        auto: "approve",
        on: (w, key) => {
          const r = run(w, PIPE);
          const ok = key === "approve";
          setNs(r, "approve-plan", ok ? "done" : "failed");
          r.state = ok ? "running" : "stopped";
          const a = ag(w, "a-plan");
          a.state = "idle";
          a.verb = "Plan approved";
        },
      },
    },
    {
      cap: "Implement: the agent works and shows what it is doing. Test results arrive as a card.",
      ms: 3200,
      do: (w) => {
        const r = run(w, PIPE);
        setNs(r, "implement", "running");
        put(r, {
          k: "agent",
          id: "p-impl",
          node: "implement",
          title: "Implement",
          verbs: ["Reading", "Editing", "Testing"],
          state: "working",
          hue: "cobalt",
          pips: { done: 3, total: 7 },
        });
        put(r, { k: "metrics", id: "p-tests", node: "implement", metrics: ["run-tests"] });
        w.metrics["run-tests"] = {
          id: "run-tests",
          title: "Tests · mast-ui",
          icon: "check",
          hue: "cobalt",
          value: "2812",
          unit: "/ 2860",
          delta: { text: "48 left", tone: "idle" },
          context: "Running · cargo test -p mast-ui",
          range: "This run",
          band: [2840, 2860],
          bandLabel: "full",
          series: { "This run": [2300, 2410, 2520, 2640, 2760, 2812] },
        };
        addAgent(w, {
          id: "a-impl",
          name: "implement (pipeline)",
          hue: "cobalt",
          state: "working",
          verb: "Running tests",
          detail: "2,812 passed so far",
          node: "implement",
          pips: { done: 3, total: 7 },
          used: ["read", "grep", "edit", "write"],
          trig: "a-plan",
        });
      },
    },
    {
      cap: "All 2860 tests pass. The card shows the change since the last run and the target range.",
      ms: 2800,
      do: (w) => {
        const r = run(w, PIPE);
        const m = w.metrics["run-tests"];
        m.value = "2860";
        m.delta = { text: "all passing", tone: "ok" };
        m.context = "Passed · 6m 41s";
        m.hue = "clover";
        m.series["This run"].push(2860);
        put(r, {
          k: "agent",
          id: "p-impl",
          node: "implement",
          title: "Implement",
          verbs: [],
          state: "done",
          hue: "cobalt",
          summary: "7 files changed · +412 −58",
          pips: { done: 7, total: 7 },
        });
        setNs(r, "implement", "done");
        const a = ag(w, "a-impl");
        a.pips = { done: 7, total: 7 };
        a.state = "idle";
        a.verb = "Done";
        a.detail = undefined;
      },
    },
    {
      cap: "Review: the diff, with one inline comment. The reviewer is you.",
      ms: 3200,
      label: "review",
      do: (w) => {
        const r = run(w, PIPE);
        const n = (r.loops.review ?? 0) + 1;
        setNs(r, "review", "waiting");
        r.state = "waiting";
        put(r, {
          k: "review",
          id: `p-rev${n}`,
          node: "review",
          round: n,
          state: "open",
          title: `Review · round ${n}`,
          comment: n === 1 ? "Name this nextTab, not pick()." : undefined,
        });
        addAsk(
          w,
          ask(
            `q-review-${n}`,
            `Review: chat-proto showcase · round ${n}`,
            "Diff +412 −58 · 7 files · tests 2860/2860",
            "pipeline",
            "Approval",
            [
              { key: "approve", label: "Approve", primary: true },
              { key: "changes", label: "Request changes" },
            ],
          ),
        );
      },
    },
    {
      cap: "You request changes. The run goes back to Implement in the same chat (loop 1 of 3).",
      ms: 2800,
      gate: {
        ask: reviewAsk,
        auto: "changes",
        next: { approve: "release", changes: "again" },
        on: (w, key) => {
          const r = run(w, PIPE);
          const n = r.loops.review ?? 0;
          const p = r.panels.find((x) => x.id === `p-rev${n + 1}`);
          if (p && p.k === "review") p.state = key === "approve" ? "approved" : "changes";
          if (key === "approve") setNs(r, "review", "done");
          else {
            r.loops.review = n + 1;
            r.state = "running";
          }
        },
      },
    },
    {
      cap: "Implement runs again with your review comment. The loop count shows on the arrow.",
      ms: 3000,
      label: "again",
      do: (w) => {
        const r = run(w, PIPE);
        setNs(r, "review", "pending");
        setNs(r, "implement", "running");
        put(r, {
          k: "agent",
          id: `p-impl${r.loops.review}`,
          node: "implement",
          title: `Implement · round ${(r.loops.review ?? 0) + 1}`,
          verbs: ["Reading the comment", "Renaming", "Testing"],
          state: "working",
          hue: "cobalt",
          pips: { done: 1, total: 2 },
        });
        const a = ag(w, "a-impl");
        a.state = "working";
        a.verb = "Renaming";
        a.pips = { done: 1, total: 2 };
      },
    },
    {
      cap: "Fixed and re-tested. Back to review, round 2.",
      ms: 2400,
      do: (w) => {
        const r = run(w, PIPE);
        const n = r.loops.review ?? 1;
        put(r, {
          k: "agent",
          id: `p-impl${n}`,
          node: "implement",
          title: `Implement · round ${n + 1}`,
          verbs: [],
          state: "done",
          hue: "cobalt",
          summary: "1 file changed · tests 2860/2860",
          pips: { done: 2, total: 2 },
        });
        setNs(r, "implement", "done");
        const a = ag(w, "a-impl");
        a.state = "idle";
        a.verb = "Done";
      },
    },
    {
      cap: "Round 2: no comments. You approve.",
      ms: 2600,
      do: (w) => {
        const r = run(w, PIPE);
        const n = (r.loops.review ?? 0) + 1;
        setNs(r, "review", "waiting");
        r.state = "waiting";
        put(r, { k: "review", id: `p-rev${n}`, node: "review", round: n, state: "open", title: `Review · round ${n}` });
        addAsk(
          w,
          ask(
            `q-review-${n}`,
            `Review: chat-proto showcase · round ${n}`,
            "Diff +9 −9 · 1 file · tests 2860/2860",
            "pipeline",
            "Approval",
            [
              { key: "approve", label: "Approve", primary: true },
              { key: "changes", label: "Request changes" },
            ],
          ),
        );
      },
      gate: {
        ask: reviewAsk,
        auto: "approve",
        next: { approve: "release", changes: "again" },
        on: (w, key) => {
          const r = run(w, PIPE);
          const n = r.loops.review ?? 0;
          const p = r.panels.find((x) => x.id === `p-rev${n + 1}`);
          if (p && p.k === "review") p.state = key === "approve" ? "approved" : "changes";
          if (key === "approve") setNs(r, "review", "done");
          else {
            r.loops.review = n + 1;
            r.state = "running";
          }
        },
      },
    },
    {
      cap: "Release: finished steps shrink to one line with their duration, and the current step shows what is happening now.",
      ms: 3200,
      label: "release",
      do: (w) => {
        const r = run(w, PIPE);
        r.state = "running";
        setNs(r, "release", "running");
        put(r, {
          k: "deck",
          id: "p-rel",
          node: "release",
          title: "Release 123",
          steps: deck([
            ["build", "Build", "running", undefined, "Compiling mast-ui (412/1043)"],
            ["tests", "Tests", "pending"],
            ["soak", "Soak", "pending"],
            ["install", "Install", "pending"],
          ]),
        });
        addAgent(w, {
          id: "a-rel",
          name: "release (pipeline)",
          hue: "clover",
          state: "working",
          verb: "Building",
          node: "release",
          trig: "a-impl",
        });
      },
    },
    {
      cap: "Build done in 3m 12s. Tests: 2860/2860.",
      ms: 2600,
      do: (w) => {
        const p = run(w, PIPE).panels.find((x) => x.id === "p-rel");
        if (p?.k === "deck")
          p.steps = deck([
            ["build", "Build", "done", "3m 12s"],
            ["tests", "Tests", "running", undefined, "mast-ui · 2112 of 2860 passed"],
            ["soak", "Soak", "pending"],
            ["install", "Install", "pending"],
          ]);
        ag(w, "a-rel").verb = "Testing";
      },
    },
    {
      cap: "Soak: CPU 12.1 % against the 12.2 % baseline. Lower is better.",
      ms: 3000,
      do: (w) => {
        const p = run(w, PIPE).panels.find((x) => x.id === "p-rel");
        if (p?.k === "deck")
          p.steps = deck([
            ["build", "Build", "done", "3m 12s"],
            ["tests", "Tests 2860/2860", "done", "6m 41s"],
            ["soak", "Soak", "running", undefined, "CPU 12.1 % vs 12.2 % baseline · 14 of 20 min"],
            ["install", "Install", "pending"],
          ]);
        ag(w, "a-rel").verb = "Soaking";
      },
    },
    {
      cap: "Install. The old binary is backed up first.",
      ms: 2400,
      do: (w) => {
        const p = run(w, PIPE).panels.find((x) => x.id === "p-rel");
        if (p?.k === "deck")
          p.steps = deck([
            ["build", "Build", "done", "3m 12s"],
            ["tests", "Tests 2860/2860", "done", "6m 41s"],
            ["soak", "Soak CPU 12.1 vs 12.2 %", "done", "20m"],
            ["install", "Install", "running", undefined, "Backing up Mast.app, then copying the new binary"],
          ]);
        ag(w, "a-rel").verb = "Installing";
      },
    },
    {
      cap: "Done. Release 123 is ready to restart. If notifications are on, a banner offers to approve from outside the app.",
      ms: 3400,
      do: (w) => {
        const r = run(w, PIPE);
        const p = r.panels.find((x) => x.id === "p-rel");
        if (p?.k === "deck") {
          p.steps = deck([
            ["build", "Build", "done", "3m 12s"],
            ["tests", "Tests 2860/2860", "done", "6m 41s"],
            ["soak", "Soak CPU 12.1 vs 12.2 %", "done", "20m"],
            ["install", "Install", "done", "4s", "Installed · restart Mast to pick it up"],
          ]);
        }
        setNs(r, "release", "done");
        setNs(r, "done", "done");
        r.state = "done";
        r.cur = null;
        r.elapsed = "38 m";
        const a = ag(w, "a-rel");
        a.state = "idle";
        a.verb = "Shipped";
        w.banner = { id: Date.now(), title: "pipeline · run 14 finished", body: "Release 123 is ready to restart." };
      },
    },
  ],
};

/* ---------- 3. Coordinator preset ---------- */
const WO = "r-wo";
const wo = (w: World) => run(w, WO);
const coord: Chapter = {
  id: "coordinator",
  title: "Coordinator preset",
  icon: "users",
  blurb: "Work Outline as a graph: one coordinator that stays open, three workers, merge gates, one auto-approved by a rule.",
  tab: TAB.run(WO, "Work Outline · coordinator"),
  intro: "Work Outline, shown as a workflow.",
  setup: (w) => {
    base(w);
    const r = newRun(w, WO, "work-outline", "Work Outline · coordinator");
    r.state = "running";
    setNs(r, "coord", "running");
    put(r, {
      k: "note",
      id: "n0",
      node: "coord",
      title: "Coordinator open",
      text: "Mast Dev · one continuous chat for the whole run. It dispatches work and merges what is ready.",
    });
    w.agents.forEach((a) => {
      if (a.id === "a-d6" || a.id === "a-docs") {
        a.state = "idle";
        a.verb = "Idle";
        a.pips = undefined;
        a.ask = undefined;
      }
    });
    w.asks = w.asks.filter((a) => a.id !== "q-merge-docs");
  },
  steps: [
    {
      cap: "Work Outline as a workflow. The coordinator stays open as one continuous chat, with no restart between batches.",
      ms: 3000,
      tab: TAB.run(WO, "Work Outline · coordinator"),
      do: () => {},
    },
    {
      cap: "The coordinator dispatches three workers. Each is an ordinary agent chat with its own permissions.",
      ms: 3200,
      do: (w) => {
        const r = wo(w);
        (["w-a", "w-b", "w-c"] as const).forEach((n) => setNs(r, n, "running"));
        put(r, {
          k: "agent",
          id: "n1",
          node: "w-a",
          title: "Workers",
          verbs: ["Dispatching", "Writing a file", "Reading"],
          state: "working",
          hue: "cobalt",
          pips: { done: 0, total: 3 },
        });
        ag(w, "a-d6").state = "working";
        ag(w, "a-d6").verb = "Writing a file";
        ag(w, "a-d6").pips = { done: 5, total: 7 };
        ag(w, "a-docs").state = "working";
        ag(w, "a-docs").verb = "Updating the handoff";
        addAgent(w, {
          id: "a-fsf",
          name: "fix-slash-focus",
          hue: "cobalt",
          state: "working",
          verb: "Reading",
          trig: "a-coord",
          pips: { done: 1, total: 5 },
        });
        ag(w, "a-coord").verb = "Waiting for 3 workers";
      },
    },
    {
      cap: "d6-display-tools finishes. Its gate “Ready to merge” appears in Needs you.",
      ms: 3000,
      do: (w) => {
        const r = wo(w);
        setNs(r, "w-a", "done");
        setNs(r, "g-a", "waiting");
        r.state = "waiting";
        put(r, {
          k: "gate",
          id: "n2",
          node: "g-a",
          ask: "q-wo-a",
          title: "Ready to merge: d6-display-tools",
          detail: "14 files · tests 2860/2860",
        });
        addAsk(
          w,
          ask(
            "q-wo-a",
            "Ready to merge: d6-display-tools",
            "14 files · tests 2860/2860 · rebased on work-outline-implementation",
            "d6-display-tools",
            "Ready to merge",
            [
              { key: "approve", label: "Merge", primary: true },
              { key: "hold", label: "Hold" },
            ],
          ),
        );
        const a = ag(w, "a-d6");
        a.state = "needs";
        a.verb = "Ready to merge";
        a.ask = "q-wo-a";
        a.pips = { done: 7, total: 7 };
      },
    },
    {
      cap: "docs-sweep finishes too. It only touches docs, which a rule you wrote covers: the gate resolves itself and says so.",
      ms: 3600,
      do: (w) => {
        const r = wo(w);
        setNs(r, "w-b", "done");
        setNs(r, "g-b", "auto");
        put(r, {
          k: "gate",
          id: "n3",
          node: "g-b",
          ask: "q-wo-b",
          title: "Ready to merge: docs-sweep",
          detail: "Auto-approved by rule allow-docs-merge",
        });
        addAsk(
          w,
          ask(
            "q-wo-b",
            "Ready to merge: docs-sweep",
            "Docs only · 3 files",
            "docs-sweep",
            "Ready to merge",
            [{ key: "approve", label: "Merge" }],
            { rule: "allow-docs-merge" },
          ),
        );
        applyResolve(w, "q-wo-b", "approve", "rule:allow-docs-merge");
        const a = ag(w, "a-docs");
        a.state = "idle";
        a.verb = "Merged";
        a.sub = "auto-approved by rule allow-docs-merge";
      },
    },
    {
      cap: "You merge d6-display-tools.",
      ms: 2400,
      gate: {
        ask: () => "q-wo-a",
        auto: "approve",
        on: (w, key) => {
          const r = wo(w);
          setNs(r, "g-a", key === "approve" ? "done" : "waiting");
          const a = ag(w, "a-d6");
          a.state = key === "approve" ? "idle" : "waiting";
          a.verb = key === "approve" ? "Merged" : "On hold";
        },
      },
    },
    {
      cap: "The third worker finishes; one more gate for you.",
      ms: 2800,
      do: (w) => {
        const r = wo(w);
        setNs(r, "w-c", "done");
        setNs(r, "g-c", "waiting");
        r.state = "waiting";
        put(r, {
          k: "gate",
          id: "n4",
          node: "g-c",
          ask: "q-wo-c",
          title: "Ready to merge: fix-slash-focus",
          detail: "2 files · tests 2860/2860",
        });
        addAsk(
          w,
          ask("q-wo-c", "Ready to merge: fix-slash-focus", "2 files · tests 2860/2860", "fix-slash-focus", "Ready to merge", [
            { key: "approve", label: "Merge", primary: true },
            { key: "hold", label: "Hold" },
          ]),
        );
        const a = ag(w, "a-fsf");
        a.state = "needs";
        a.verb = "Ready to merge";
        a.ask = "q-wo-c";
      },
    },
    {
      cap: "You merge it.",
      ms: 2200,
      gate: {
        ask: () => "q-wo-c",
        auto: "approve",
        on: (w, key) => {
          const r = wo(w);
          setNs(r, "g-c", key === "approve" ? "done" : "waiting");
          const a = ag(w, "a-fsf");
          a.state = "idle";
          a.verb = key === "approve" ? "Merged" : "On hold";
        },
      },
    },
    {
      cap: "All three branches merge, then release 123 builds and installs.",
      ms: 3000,
      do: (w) => {
        const r = wo(w);
        r.state = "running";
        setNs(r, "release", "running");
        put(r, {
          k: "deck",
          id: "n5",
          node: "release",
          title: "Merge + release",
          steps: deck([
            ["merge", "Merge 3 branches", "done", "41s"],
            ["tests", "Tests 2860/2860", "done", "6m 41s"],
            ["build", "Build", "running", undefined, "Installed-profile build · 612 of 1043"],
          ]),
        });
        ag(w, "a-coord").verb = "Releasing";
        ag(w, "a-coord").state = "working";
      },
    },
    {
      cap: "Run done. The coordinator is still open for the next batch: its chat never closed.",
      ms: 3400,
      do: (w) => {
        const r = wo(w);
        const p = r.panels.find((x) => x.id === "n5");
        if (p?.k === "deck")
          p.steps = deck([
            ["merge", "Merge 3 branches", "done", "41s"],
            ["tests", "Tests 2860/2860", "done", "6m 41s"],
            ["build", "Build", "done", "3m 12s"],
            ["install", "Install", "done", "4s"],
          ]);
        setNs(r, "release", "done");
        setNs(r, "done", "done");
        r.state = "done";
        r.cur = "coord";
        r.loops.coord = 1;
        const a = ag(w, "a-coord");
        a.state = "waiting";
        a.verb = "Waiting for the next batch";
      },
    },
  ],
};

/* ---------- 4. A long job goes wrong, safely ---------- */
const BN = "r-bench";
const diskAt = (w: World, gb: number, log: string) => {
  const m = w.metrics.disk;
  m.value = gb.toFixed(gb % 1 ? 1 : 0);
  m.series.Today.push(gb);
  m.delta = { text: `${Math.round(139 - gb)} GB`, tone: gb <= 55 ? "err" : "gate" };
  m.hue = gb <= 55 ? "cadmium" : "clover";
  m.context = log;
};
const bench: Chapter = {
  id: "bench",
  title: "A long job goes wrong, safely",
  icon: "alert",
  blurb: "A benchmark recording hits the disk guard at 50 GB free and stops itself.",
  tab: TAB.run(BN, "Benchmark · tauri-app"),
  intro: "Last night’s benchmark, with synthetic numbers.",
  setup: (w) => {
    base(w);
    const r = newRun(w, BN, "bench", "Benchmark · tauri-app scroll and stream");
    r.state = "running";
    setNs(r, "build", "running");
    w.metrics.disk.value = "96";
    w.metrics.disk.series.Today = [96, 96, 96];
    w.metrics.disk.delta = { text: "0 GB", tone: "idle" };
    w.metrics.disk.context = "Guard stops jobs at 50 GB free";
    w.metrics.disk.range = "Today";
    const a = ag(w, "a-bench");
    a.pips = { done: 0, total: 10 };
    a.verb = "Building apps";
    put(r, {
      k: "deck",
      id: "b-deck",
      node: "record",
      title: "Benchmark · tauri-app scroll and stream",
      steps: deck([
        ["build", "Build apps", "running", undefined, "tauri-app, mast: release profile"],
        ["warm", "Warm up", "pending"],
        ["record", "Record 120 scenarios", "pending"],
        ["analyse", "Analyse", "pending"],
      ]),
    });
    put(r, { k: "metrics", id: "b-disk", node: "record", metrics: ["disk"] });
  },
  steps: [
    {
      cap: "A long job. The disk guard is on: the job must stop at 50 GB free. The numbers are synthetic; the story is real.",
      ms: 3200,
      tab: TAB.run(BN, "Benchmark · tauri-app"),
      do: () => {},
    },
    {
      cap: "Build and warm-up are done. Recording starts: 120 scenarios, one large file each.",
      ms: 3000,
      do: (w) => {
        const r = run(w, BN);
        setNs(r, "build", "done");
        setNs(r, "warm", "done");
        setNs(r, "record", "running");
        const p = r.panels.find((x) => x.id === "b-deck");
        if (p?.k === "deck")
          p.steps = deck([
            ["build", "Build apps", "done", "4m 02s"],
            ["warm", "Warm up", "done", "1m 10s"],
            ["record", "Record 120 scenarios", "running", undefined, "scroll-500 · recording 12 of 120"],
            ["analyse", "Analyse", "pending"],
          ]);
        const a = ag(w, "a-bench");
        a.verb = "Recording a scenario";
        a.detail = "recording 12 of 120";
        a.pips = { done: 1, total: 10 };
        diskAt(w, 88, "Recording 12 of 120 · 0.7 GB per scenario");
      },
    },
    {
      cap: "Free space falls with every recording. The card shows the trend against the guard line.",
      ms: 3000,
      do: (w) => {
        const p = run(w, BN).panels.find((x) => x.id === "b-deck");
        if (p?.k === "deck") p.steps[2].log = "stream-2k · recording 41 of 120";
        ag(w, "a-bench").detail = "recording 41 of 120";
        diskAt(w, 71, "Recording 41 of 120 · guard at 50 GB");
        ag(w, "a-bench").pips = { done: 4, total: 10 };
      },
    },
    {
      cap: "Still above the guard, but the line is close.",
      ms: 2800,
      do: (w) => {
        const p = run(w, BN).panels.find((x) => x.id === "b-deck");
        if (p?.k === "deck") p.steps[2].log = "expand-100 · recording 78 of 120";
        diskAt(w, 57, "Recording 78 of 120 · 7 GB above the guard");
        ag(w, "a-bench").pips = { done: 7, total: 10 };
      },
    },
    {
      cap: "The guard fires at 50 GB free. The job stops itself, keeps what it has, and the card says so plainly.",
      ms: 4200,
      do: (w) => {
        const r = run(w, BN);
        setNs(r, "record", "stopped");
        setNs(r, "stopped", "stopped");
        r.state = "stopped";
        r.cur = "stopped";
        diskAt(w, 50, "Stopped by the disk guard · nothing deleted");
        const p = r.panels.find((x) => x.id === "b-deck");
        if (p?.k === "deck") {
          p.steps[2] = { ...p.steps[2], state: "stopped", title: "Record: stopped by disk guard", dur: "41m", log: undefined };
          p.steps[3].state = "pending";
          p.plain =
            "Stopped by the disk guard at 50 GB free (limit 50 GB). 91 of 120 recordings were kept. Nothing was deleted, and the apps are still installed.";
        }
        const a = ag(w, "a-bench");
        a.state = "needs";
        a.verb = "Stopped by disk guard";
        a.sub = "91 of 120 kept";
        a.ask = "q-bench";
        a.pips = { done: 9, total: 10 };
        addAsk(
          w,
          ask(
            "q-bench",
            "Benchmark stopped at 50 GB free",
            "91 of 120 recordings kept. Free space, then resume the rest?",
            "bench-runner",
            "Question",
            [
              { key: "resume", label: "Clean caches and resume", primary: true },
              { key: "analyse", label: "Analyse the 91" },
              { key: "keep", label: "Leave stopped" },
            ],
          ),
        );
      },
    },
    {
      cap: "The run asks what to do. You choose: clean caches (disk-cleanup skill) and resume. The decision is recorded.",
      ms: 3000,
      gate: {
        ask: () => "q-bench",
        auto: "resume",
        on: (w, key) => {
          const r = run(w, BN);
          r.state = "waiting";
          const p = r.panels.find((x) => x.id === "b-deck");
          if (p?.k === "deck") p.options = key;
          const a = ag(w, "a-bench");
          a.state = key === "keep" ? "idle" : "waiting";
          a.verb = key === "resume" ? "Waiting for disk-cleanup" : key === "analyse" ? "Analysing 91 recordings" : "Stopped";
        },
      },
    },
  ],
};

/* ---------- 5. Decide with a card ---------- */
const decide: Chapter = {
  id: "decide",
  title: "Decide with a card",
  icon: "flag",
  blurb: "A question card with clickable options. Clicking records the decision.",
  tab: TAB.decide,
  intro: "A question card inside a chat.",
  setup: (w) => {
    base(w);
    w.chat = [
      { id: "m1", who: "you", text: "any open questions?" },
      { id: "m2", who: "agent", text: "2 are open. The first blocks chat-proto:", ask: "q-preview" },
    ];
  },
  steps: [
    {
      cap: "A question card in a chat. The same question sits in Needs you on the Now tab.",
      ms: 3000,
      tab: TAB.decide,
      do: (w) => {
        w.spot = "q-preview";
      },
    },
    {
      cap: "You click “On”. The card records the decision and the ask leaves Needs you.",
      ms: 2800,
      gate: {
        ask: () => "q-preview",
        auto: "on",
        on: (w, key) => {
          w.spot = null;
          const a = w.asks.find((x) => x.id === "q-preview");
          w.chat.push(
            { id: "m3", who: "you", text: `Preview tabs: ${a?.res?.label ?? key}` },
            { id: "m4", who: "agent", text: "Recorded.", rec: "D-31 · asked by chat-proto · sent to the agent" },
          );
        },
      },
    },
    {
      cap: "The agent got the answer and carries on. The status line now says 1 ask for you.",
      ms: 3200,
      do: (w) => {
        w.spot = "status";
      },
    },
    {
      cap: "Decisions are kept and searchable. Try another card in free mode.",
      ms: 2200,
      do: (w) => {
        w.spot = null;
      },
    },
  ],
};

export const CHAPTERS: Chapter[] = [morning, pipeline, coord, bench, decide];
export { initialWorld };
