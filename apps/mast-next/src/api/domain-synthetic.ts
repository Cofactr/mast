import { PRESETS } from "../concepts/next/wf/schema";
import { getWf, subscribeWf } from "../concepts/next/wf/store";
import { lib } from "../concepts/next/lib/library";
import { LIBS, SPACE_NAME, SPACE_RULES, usedBy } from "../concepts/next/lib/library";
import { PROJECTS, itemSetsOf } from "../concepts/next/proj/sim";
import { REGIONS, WORLD } from "../concepts/canvas/layout";
import {
  CI,
  DOCS_DIFF,
  FINDINGS,
  MERGE_DIFF,
  PLAN_STEPS,
  PR_DIFF,
  RELEASE_NOTES,
  SHEET,
  TESTS,
  evKind,
} from "../concepts/next/evidence/data";
import { applyResolve, store, type World } from "../world";
import type { Domain, DomainStore, EvidenceRecord, LibraryWorkflow } from "./domain";

/** Evidence for a decision, by what kind of decision it is. Stand-in data only. */
function evidenceOf(w: World, id: string): EvidenceRecord | null {
  const a = w.asks.find((x) => x.id === id);
  if (!a) return null;
  const k = evKind(a, id);
  const rec: EvidenceRecord = { decisionId: id };
  if (k === "pr" || k === "review") Object.assign(rec, { diff: PR_DIFF, tests: [...TESTS], ci: [...CI] });
  if (k === "merge") Object.assign(rec, { diff: MERGE_DIFF, tests: [...TESTS], ci: [...CI] });
  if (k === "docs") rec.diff = DOCS_DIFF;
  if (k === "row" || k === "hd") rec.sheetRows = SHEET;
  if (k === "plan") rec.planSteps = [...PLAN_STEPS];
  if (k === "theirpr") rec.findings = FINDINGS;
  const notes = RELEASE_NOTES[w.release.title];
  if (notes && (id === "rel" || a.kind === "Ready to merge")) rec.releaseNotes = notes;
  return rec;
}
const libraryOf = (): Domain["library"] => {
  const st = lib.get();
  const workflows: LibraryWorkflow[] = LIBS.map((l) => ({
    id: l.id,
    space: l.space,
    name: l.name,
    label: l.label,
    from: l.from,
    skills: l.skills,
    latest: st.latest[l.id] ?? l.first,
    first: l.first,
    versions: st.files[l.id] ?? {},
    usedBy: usedBy(l.id),
  }));
  return {
    workflows,
    triggers: st.triggers.map((t) => ({ id: t.id, workflow: t.wf, text: t.text, on: t.on, title: t.title })),
    links: Object.fromEntries(Object.entries(st.links).map(([k, v]) => [k, { workflow: v.wf, version: v.v }])),
  };
};
export function buildDomain(w: World): Domain {
  const wfDocs = getWf().docs;
  return {
    source: "stand-in",
    now: Date.now(),
    spaces: Object.entries(SPACE_NAME).map(([id, name]) => ({
      id,
      name,
      rules: [...SPACE_RULES[id as keyof typeof SPACE_RULES].map((text, i) => ({ id: `${id}-${i}`, text })), ...[]],
    })),
    projects: Object.values(PROJECTS).map((p) => ({
      id: p.id,
      name: p.name,
      workflowDoc: p.doc,
      preset: p.preset,
      idPrefix: p.idp,
      started: w.proj?.[p.id]?.started,
      planned: w.proj?.[p.id]?.planned,
    })),
    // a project that has not been planned has no items yet
    items: Object.fromEntries(
      Object.keys(PROJECTS).map((pid) => [pid, pid === "quotes" && !w.proj?.quotes?.planned ? [] : (itemSetsOf()[pid] ?? [])]),
    ),
    approvalRules: w.rules ?? [],
    workflows: Object.fromEntries(Object.entries(wfDocs).map(([name, d]) => [name, d.good])),
    library: libraryOf(),
    chats: w.agents,
    decisions: w.asks,
    runs: w.runs,
    events: w.events,
    metrics: w.metrics,
    release: w.release,
    banner: w.banner,
    canvas: { regions: REGIONS, size: { w: WORLD.w, h: WORLD.h } },
    evidence: (id) => evidenceOf(w, id),
  };
}

/** The synthetic world as a domain store, for the walkthrough. Stand-in data only. */
export function createSyntheticDomain(): DomainStore {
  let cache: { w: World; wf: unknown; lib: unknown; d: Domain } | null = null;
  const get = () => {
    const w = store.get();
    const wf = getWf();
    const l = lib.get();
    if (!cache || cache.w !== w || cache.wf !== wf || cache.lib !== l) cache = { w, wf, lib: l, d: buildDomain(w) };
    return cache.d;
  };
  return {
    get,
    subscribe: (f) => {
      const a = store.subscribe(f);
      const b = subscribeWf(f);
      return () => {
        a();
        b();
      };
    },
    actions: {
      resolveDecision: (id, key, by) => store.mutate((w) => applyResolve(w, id, key, by)),
      startProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], started: true } };
        }),
      planProject: (id) =>
        store.mutate((w) => {
          w.proj = { ...w.proj, [id]: { ...w.proj?.[id], planned: true } };
        }),
      queueRestart: () =>
        store.mutate((w) => {
          w.release.restart = "pending";
        }),
      addRule: (text) =>
        store.mutate((w) => {
          w.rules = [...(w.rules ?? []), { id: `r-${(w.rules?.length ?? 0) + 1}`, text }];
        }),
    },
  };
}
void PRESETS;
