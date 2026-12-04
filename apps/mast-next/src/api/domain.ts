/**
 * The data Mast Next's screens read, in one typed interface. The canvas map, project hub, workflow lanes, review, inbox and chats consume
 * this and nothing else: no `useWorld`, no mock "extras", no thin view for a bridge without detail. The synthetic world is one
 * implementation of it, for the walkthrough only. Mast Next's own store will be the other.
 *
 * Names follow Mast Next's domain (chats, decisions, items), not the prototype's (agents, asks). The record shapes are the prototype's
 * today and are meant to be aligned to the record and view types of crates/next-core when they are published; each group below says who
 * reads it, from the inventory in DOMAIN.md.
 */
import { useSyncExternalStore } from "react";
import type { Agent, Ask, Banner, DeckStep, Ev, Metric, Run } from "../world";
import type { ItemSeed } from "../concepts/next/proj/sim";
import type { WfFile } from "../concepts/next/wf/schema";
import type { RegionDef } from "../concepts/canvas/layout";
import type { DFile } from "../concepts/common/data";

/** Records: the prototype's shapes under domain names. */
export type ChatRecord = Agent;
export type DecisionRecord = Ask;
export type RunRecord = Run;
export type MetricRecord = Metric;
export type ActivityEvent = Ev;
export type ReleaseStep = DeckStep;
export type ItemRecord = ItemSeed;
export type WorkflowFile = WfFile;
export type CanvasRegion = RegionDef;

export interface ReleaseRecord {
  id: string;
  title: string;
  steps: ReleaseStep[];
  restart: "ready" | "pending" | "building";
}
export interface ProjectRecord {
  id: string;
  name: string;
  /** The workflow document this project's board, lanes and views are drawn from, and the library workflow it was copied from. */
  workflowDoc: string;
  preset: string;
  /** Prefix for item ids ("DEP"), or a lane name when there is no tracker id. */
  idPrefix: string;
  /** Set in the walkthrough: the project has been started or planned. */
  started?: boolean;
  planned?: boolean;
}
/** What a decision's Evidence screen shows beyond the decision itself. Read by evidence/Evidence.tsx, Review.tsx and the Inbox. */
export interface EvidenceRecord {
  decisionId: string;
  diff?: DFile[];
  /** [suite, result, duration] */
  tests?: [string, string, string][];
  /** [check, result, duration] */
  ci?: [string, string, string][];
  sheetRows?: [string, string, string][];
  releaseNotes?: string[];
  findings?: { id: string; file: string; line: number; text: string; real: boolean }[];
  planSteps?: string[];
}
/** A workflow in a space's library, the versions it has, and where it is used. Read by lib/LibraryUi.tsx and the project setup screens. */
export interface LibraryWorkflow {
  id: string;
  space: string;
  name: string;
  label: string;
  /** The preset or workflow it was made from. */
  from: string;
  skills: string[];
  /** Latest version number, and the first one in this library. */
  latest: number;
  first: number;
  /** Version -> file. */
  versions: Record<number, WorkflowFile>;
  usedBy: string[];
}
export interface Trigger {
  id: string;
  workflow: string;
  text: string;
  on: boolean;
  title: string;
}
export interface SpaceRecord {
  id: string;
  name: string;
  /** Standing approval rules of the space. */
  rules: { id: string; text: string }[];
}

export interface Domain {
  /** How this data was made: "stand-in" for the synthetic world, "next" for Mast Next's own store. */
  readonly source: "stand-in" | "next";
  /** The time everything is shown relative to, in milliseconds. */
  readonly now: number;

  // Work: what exists. Read by NextApp, the canvas map, the project hub, the Board and the lanes.
  spaces: SpaceRecord[];
  projects: ProjectRecord[];
  /** Standing approval rules the user added. */
  approvalRules: { id: string; text: string }[];
  /** Items by project id. */
  items: Record<string, ItemRecord[]>;
  /** Project workflows by document name. */
  workflows: Record<string, WorkflowFile>;
  library: { workflows: LibraryWorkflow[]; triggers: Trigger[]; links: Record<string, { workflow: string; version: number }> };

  // Chats and decisions. Read by the Inbox, chats, vitals, ⌘K, the canvas and the lanes.
  chats: ChatRecord[];
  decisions: DecisionRecord[];

  // Runs and activity. Read by the workflow lanes, the canvas and vitals.
  runs: Record<string, RunRecord>;
  events: ActivityEvent[];
  metrics: Record<string, MetricRecord>;
  release: ReleaseRecord;
  banner: Banner | null;

  // The canvas map: regions, where each workflow sits, and the drawn workflows.
  canvas: { regions: CanvasRegion[]; size: { w: number; h: number } };

  /** The evidence behind one decision; null when it has none. */
  evidence(decisionId: string): EvidenceRecord | null;
}

/** What the screens can change. Every change goes through the store, never into the records. */
export interface DomainActions {
  /** Answer a decision with one of its options. */
  resolveDecision(id: string, optionKey: string, by: string): void;
  startProject(id: string): void;
  planProject(id: string): void;
  addRule(text: string): void;
  /** Queue the release's restart. */
  queueRestart(): void;
}
/** A source of the domain: the synthetic world, or Mast Next's own store. */
export interface DomainStore {
  get(): Domain;
  subscribe(listener: () => void): () => void;
  actions: DomainActions;
}

let current: DomainStore | null = null;
const listeners = new Set<() => void>();
/** Choose where the domain comes from. Called once at startup. */
export function setDomainStore(store: DomainStore): void {
  current = store;
  listeners.forEach((f) => f());
}
const need = (): DomainStore => {
  if (!current) throw new Error("No domain store has been set.");
  return current;
};
/** The screens' one way to read data. */
export function useDomain(): Domain {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      const off = need().subscribe(f);
      return () => {
        listeners.delete(f);
        off();
      };
    },
    () => need().get(),
  );
}
export const domainActions = (): DomainActions => need().actions;
export const domainNow = (): Domain => need().get();

/** Decisions still waiting for an answer. */
export const openDecisions = (d: Domain) => d.decisions.filter((a) => !a.res);
/** The one-line state of everything: counts and the lamp. Read by the header, vitals and the chat cards. */
export function summary(d: Domain, win?: 1 | 2) {
  const ag = win ? d.chats.filter((a) => a.win === win) : d.chats;
  const working = ag.filter((a) => a.state !== "idle").length;
  const asks = openDecisions(d).length;
  const err = ag.some((a) => a.state === "error");
  const disk = d.metrics.disk?.value;
  const lamp: "error" | "needs" | "ready" | "working" | "idle" = err
    ? "error"
    : asks
      ? "needs"
      : d.release.restart === "ready"
        ? "ready"
        : working
          ? "working"
          : "idle";
  return { total: ag.length, working, asks, disk, lamp, release: d.release.restart };
}
/** One project's record, with its started and planned state. */
export const projectOf = (d: Domain, id: string) => d.projects.find((p) => p.id === id);
