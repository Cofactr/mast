import { useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { resolveAsk, usePlayer } from "../../player";
import type { Ask } from "../../world";
import { domainActions, type Domain, useDomain } from "../../api/domain";

export type Kind = "failure" | "approval" | "review" | "question" | "merge" | "release" | "stale";
export interface Act {
  key: string;
  label: string;
  hot: string;
  primary?: boolean;
  danger?: boolean;
  run: () => void;
}
export interface Res {
  label: string;
  by: string;
  rule?: string;
}
export interface Item {
  id: string;
  kind: Kind;
  title: string;
  sub: string;
  owner: string;
  age: string;
  ask?: Ask;
  acts: Act[];
  res?: Res;
  rank: number;
  note?: string;
}

/** Local (non-world) decisions: snoozed or stopped jobs, auto-approved-by-rule notices. */
interface Local {
  done: Record<string, Res>;
}
let local: Local = { done: {} };
const subs = new Set<() => void>();
const setLocal = (p: Partial<Local>) => {
  local = { ...local, ...p };
  subs.forEach((f) => f());
};
const useLocal = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => local,
  );
export const resetLocal = () => setLocal({ done: {} });
const finish = (id: string, r: Res) => setLocal({ done: { ...local.done, [id]: r } });

const RANK: Record<Kind, number> = { failure: 0, approval: 1, review: 1, question: 2, merge: 3, release: 4, stale: 5 };
const kindOf = (a: Ask): Kind =>
  a.id === "q-bench"
    ? "failure"
    : a.id === "q-plan"
      ? "approval"
      : a.id.startsWith("q-review")
        ? "review"
        : a.kind === "Ready to merge"
          ? "merge"
          : "question";

function actsFor(a: Ask, kind: Kind): Act[] {
  let digit = 0;
  return a.options.map((o) => {
    const neg = ["reject", "changes", "hold", "keep", "later", "off"].includes(o.key);
    const hot =
      o.key === "approve"
        ? "a"
        : o.key === "changes" || o.key === "reject" || (o.key === "hold" && kind === "merge")
          ? "r"
          : o.key === "diff"
            ? "e"
            : String(++digit);
    const danger = !!o.danger || o.key === "reject";
    return {
      key: o.key,
      label: o.label,
      hot,
      primary: !!o.primary && !neg,
      danger,
      run: () => {
        if (o.key === "diff") return;
        resolveAsk(a.id, o.key, "you");
      },
    };
  });
}

/** `noStale` drops the long-job nudge (Mast Next has no long-job slot). */
export function useItems(opts: { noStale?: boolean } = {}): { open: Item[]; done: Item[]; chapter: string | null; w: Domain } {
  const w = useDomain();
  const p = usePlayer();
  const L = useLocal();
  const chapter = p.chapter;
  useEffect(() => {
    if (p.i === 0) resetLocal();
  }, [p.chapter, p.i]);
  const all = useMemo(() => {
    const out: Item[] = [];
    for (const a of w.standIn.decisions) {
      const kind = kindOf(a);
      out.push({
        id: a.id,
        kind,
        title: a.title,
        sub: a.detail,
        owner: a.owner,
        age: a.age,
        ask: a,
        acts: actsFor(a, kind),
        rank: RANK[kind],
        res: a.res ? { label: a.res.label, by: a.res.by, rule: a.res.by.startsWith("rule:") ? a.res.by.slice(5) : undefined } : undefined,
        note: a.id === "q-merge-docs" ? "Rule allow-docs-merge did not apply: crates/ui/src/lib.rs is outside docs/." : undefined,
      });
    }
    const relShown = chapter !== "pipeline" || w.standIn.runs["r-pipe"]?.state === "done";
    if (relShown && w.standIn.release.restart !== "building") {
      const pending = w.standIn.release.restart !== "ready";
      out.push({
        id: "rel",
        kind: "release",
        title: `${w.standIn.release.title} is ready to restart`,
        sub:
          w.standIn.release.title === "Release 124"
            ? "Build, tests 2866/2866, soak CPU 12.0 vs 12.2 %, installed."
            : "Build, tests 2860/2860, soak CPU 12.1 vs 12.2 %, installed.",
        owner: "release",
        age: "11 m",
        rank: RANK.release,
        acts: [
          {
            key: "restart",
            label: "Restart Mast",
            hot: "a",
            primary: true,
            run: () => domainActions().queueRestart(),
          },
        ],
        res: pending ? { label: "Restart queued (simulated)", by: "you" } : undefined,
      });
    }
    const bench = w.standIn.chats.find((a) => a.id === "a-bench");
    if (!opts.noStale && chapter !== "pipeline" && bench && bench.state === "working")
      out.push({
        id: "stale-bench",
        kind: "stale",
        title: "bench-runner has run 41 min",
        sub: "Expected about 25 min. Recording 6 of 10 scenarios; disk 139 GB free.",
        owner: "bench-runner",
        age: "41 m",
        rank: RANK.stale,
        acts: [
          {
            key: "wait",
            label: "Keep waiting",
            hot: "a",
            primary: true,
            run: () => finish("stale-bench", { label: "Snoozed 1 h", by: "you" }),
          },
          { key: "stop", label: "Stop job", hot: "r", danger: true, run: () => finish("stale-bench", { label: "Stopped", by: "you" }) },
        ],
        res: L.done["stale-bench"],
      });
    const inst = w.standIn.runs["r-pipe"]?.panels.find((x) => x.k === "deck" && x.id === "p-rel");
    if (
      chapter === "pipeline" &&
      inst?.k === "deck" &&
      ["running", "done"].includes(inst.steps.find((s) => s.id === "install")?.state ?? "")
    )
      out.push({
        id: "auto-install",
        kind: "release",
        title: "Install release 123 over Mast.app",
        sub: "Backs up the old binary first. Overwrites the installed app.",
        owner: "release",
        age: "now",
        rank: 6,
        acts: [],
        res: { label: "Installed", by: "rule:allow-install-after-green", rule: "allow-install-after-green" },
      });
    return out.sort((a, b) => a.rank - b.rank);
  }, [w, chapter, L, opts.noStale]);
  // resolved items linger briefly so they can slide away
  const seen = useRef<Record<string, number>>({});
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  for (const it of all)
    if (it.res && !(it.id in seen.current)) {
      seen.current[it.id] = now;
      setTimeout(bump, it.res.rule ? 3200 : 700);
    }
  const lingering = (it: Item) => it.res && now - (seen.current[it.id] ?? 0) < (it.res.rule ? 3000 : 600);
  const open = all.filter((i) => !i.res || lingering(i));
  const done = all.filter((i) => i.res);
  return { open, done, chapter, w };
}
