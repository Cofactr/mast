import { store, type Ask, type DeckStep, type World } from "../../../world";
import { ixGroups } from "../inboxui";
import { extraHooks, later } from "../scale/seed";
import { tabs } from "../tabs";

/** Things that happen in the mock world during the walkthrough: a project starts, planning asks questions, the disk fills, a release builds. */
const ask = (id: string, title: string, detail: string, kind: Ask["kind"], options: Ask["options"], extra: Partial<Ask> = {}): Ask => ({
  id,
  kind,
  title,
  detail,
  owner: "Supplier quotes",
  age: "now",
  options,
  project: "quotes",
  ...extra,
});
const HD1 = () =>
  ask(
    "q-qte-hd-1",
    "Human Doc question: do suppliers send quotes as PDF?",
    "Open question from the planning agent, in the “Open questions” block of the Human Doc.",
    "Question",
    [
      { key: "pdf", label: "Mostly PDF", primary: true },
      { key: "mixed", label: "PDF and email text" },
    ],
    { cat: "answer", inputs: ["doc"] },
  );
const HD2 = () =>
  ask(
    "q-qte-hd-2",
    "Human Doc question: keep imported quotes for how long?",
    "Open question from the planning agent.",
    "Question",
    [
      { key: "90", label: "90 days", primary: true },
      { key: "forever", label: "Keep all" },
    ],
    { cat: "answer", inputs: ["doc"] },
  );
const PLAN = () =>
  ask(
    "q-qte-plan",
    "Approve plan and create tickets?",
    "Plan artifact and decision sheet are ready: 12 rows decided, 6 tickets proposed.",
    "Approval",
    [
      { key: "approve", label: "Approve", primary: true },
      { key: "changes", label: "Request changes" },
    ],
    { cat: "approve", inputs: ["plan", "sheet"] },
  );
const put = (w: World, a: Ask) => {
  if (!w.asks.some((x) => x.id === a.id)) w.asks.unshift(a);
};

/** Start the Supplier quotes project from its Linear project with the Cofactr project workflow. */
export function startQuotes() {
  store.mutate((w) => {
    w.proj = { ...w.proj, quotes: { started: true } };
    put(w, HD1());
    if (!w.agents.some((a) => a.id === "s-q-plan"))
      w.agents.push({
        id: "s-q-plan",
        name: "Supplier quotes planning",
        hue: "cobalt",
        perm: "safe",
        state: "working",
        verb: "Reading the Human Doc",
        model: "Opus",
        win: 1,
        tools: [],
        used: [],
        subs: [],
        conv: [],
        started: "just now",
        calls: 3,
        syn: true,
      });
  });
  ixGroups.set("quotes", true);
  tabs.open("chat:orch-quotes");
}
/** Follow-ups for the planning asks. Called when one is answered. */
export function planningNext(id: string, key: string) {
  if (id === "q-qte-hd-1") later(1500, () => store.mutate((w) => put(w, HD2())));
  if (id === "q-qte-hd-2") later(1800, () => store.mutate((w) => put(w, PLAN())));
  if (id === "q-qte-plan" && key === "approve")
    store.mutate((w) => {
      w.proj = { ...w.proj, quotes: { started: true, planned: true } };
      const a = w.agents.find((x) => x.id === "s-q-plan");
      if (a) {
        a.state = "idle";
        a.verb = "Plan approved";
      }
    });
}

/** The benchmark recording fills the disk overnight. */
export function diskLow() {
  store.mutate((w) => {
    const m = w.metrics.disk;
    m.value = "52";
    m.series.Today = [...m.series.Today, 52];
    m.delta = { text: "87 GB", tone: "err" };
    m.hue = "cadmium";
    m.context = "The recording filled the disk · the guard stops jobs at 50 GB";
    put(
      w,
      ask(
        "q-disk",
        "Disk is down to 52 GB",
        "The nightly recording filled it. The guard stops jobs at 50 GB. Clean caches and continue?",
        "Question",
        [
          { key: "clean", label: "Clean caches and continue", primary: true },
          { key: "stop", label: "Stop the jobs", danger: true },
        ],
        { project: "bench", owner: "bench-runner", cat: "disk", inputs: ["disk"] },
      ),
    );
    const a = w.agents.find((x) => x.id === "a-bench");
    if (a) {
      a.state = "needs";
      a.verb = "Waiting: disk low";
    }
  });
  ixGroups.set("bench", true);
}
export function diskRecovered(key: string) {
  store.mutate((w) => {
    const a = w.agents.find((x) => x.id === "a-bench");
    if (key === "clean") {
      const m = w.metrics.disk;
      m.value = "131";
      m.series.Today = [...m.series.Today, 131];
      m.delta = { text: "79 GB", tone: "ok" };
      m.hue = "clover";
      m.context = "Caches cleaned · back above the guard";
      if (a) {
        a.state = "working";
        a.verb = "Recording a scenario";
      }
    } else if (a) {
      a.state = "idle";
      a.verb = "Stopped";
    }
  });
}

/** Release 124 builds as a long job: build, tests, soak, install. */
const steps = (s: [string, string, DeckStep["state"], string?, string?][]): DeckStep[] =>
  s.map(([id, title, state, dur, log]) => ({
    id,
    title,
    icon: id === "build" ? "cube" : id === "tests" ? "check" : id === "soak" ? "chart" : "file",
    state,
    dur,
    log,
  }));
export function startRelease() {
  const set = (restart: World["release"]["restart"], st: DeckStep[]) =>
    store.mutate((w) => {
      w.release = { id: "rel124", title: "Release 124", restart, steps: st };
    });
  set(
    "building",
    steps([
      ["build", "Build", "running"],
      ["tests", "Tests", "pending"],
      ["soak", "Soak", "pending"],
      ["install", "Install", "pending"],
    ]),
  );
  later(2200, () => {
    set(
      "building",
      steps([
        ["build", "Build", "done", "3m 02s"],
        ["tests", "Tests", "running", undefined, "mast-ui · 1180 of 2866 passed"],
        ["soak", "Soak", "pending"],
        ["install", "Install", "pending"],
      ]),
    );
    later(3200, () => {
      set(
        "building",
        steps([
          ["build", "Build", "done", "3m 02s"],
          ["tests", "Tests 2866/2866", "done", "6m 48s"],
          ["soak", "Soak", "running", undefined, "CPU 12.0 % against the 12.2 % baseline"],
          ["install", "Install", "pending"],
        ]),
      );
      later(3000, () => {
        set(
          "building",
          steps([
            ["build", "Build", "done", "3m 02s"],
            ["tests", "Tests 2866/2866", "done", "6m 48s"],
            ["soak", "Soak CPU 12.0 vs 12.2 %", "done", "20m"],
            ["install", "Install", "running"],
          ]),
        );
        later(1500, () =>
          set(
            "ready",
            steps([
              ["build", "Build", "done", "3m 02s"],
              ["tests", "Tests 2866/2866", "done", "6m 48s"],
              ["soak", "Soak CPU 12.0 vs 12.2 %", "done", "20m"],
              ["install", "Install", "done", "4s", "Installed Mast.app · restart to pick it up"],
            ]),
          ),
        );
      });
    });
  });
}

extraHooks.push((id, key) => {
  planningNext(id, key);
  if (id === "q-disk") diskRecovered(key);
});
