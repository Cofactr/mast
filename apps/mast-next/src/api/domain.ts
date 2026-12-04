/**
 * The data Mast Next's screens read, in one typed interface. The canvas map, project hub, workflow lanes, review, inbox and chats consume
 * this and nothing else: no `useWorld`, no mock "extras", no thin view for a bridge without detail. The synthetic world is one
 * implementation of it, for the walkthrough only. Mast Next's own store will be the other.
 *
 * Two parts. `core` is Mast Next's own model, field for field as crates/next-core/src/model.rs publishes it (branch next-core at
 * 18f5195e4): the plan generates these TypeScript types from the Rust ones later, so names and shapes here must not drift from them.
 * `standIn` holds the records the screens still need that the model does not have. Each one is listed in DOMAIN.md under "Gaps". It is
 * stand-in data, and it shrinks as the model grows; nothing in it is a promise about the model.
 */
import { useSyncExternalStore } from "react";
import type { Agent, Ask as WorldAsk, Banner, DeckStep, Ev, Metric, Run as WorldRun } from "../world";
import type { ItemSeed } from "../concepts/next/proj/sim";
import type { WfFile } from "../concepts/next/wf/schema";
import type { RegionDef } from "../concepts/canvas/layout";
import type { DFile } from "../concepts/common/data";
import type { Definition, Layout } from "../workflow/index";

/* ---------- core: crates/next-core/src/model.rs, field for field ---------- */
export interface Project {
  id: string;
  name: string;
  workflowId: string;
}
export interface Workflow {
  id: string;
  name: string;
}
export interface WorkflowVersion {
  id: string;
  workflowId: string;
  definition: Definition;
  layout: Layout | null;
}
export type TicketStatus = "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
/** Tickets are flat: a dependency list and no parent. */
export interface Ticket {
  id: string;
  projectId: string;
  title: string;
  nodeId: string | null;
  group: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
}
export interface TicketDependency {
  ticketId: string;
  dependsOnTicketId: string;
}
export interface Run {
  id: string;
  projectId: string;
  ticketId: string | null;
  workflowVersionId: string;
  title: string;
  state: string;
  currentNode: string | null;
}
export interface ChatRef {
  chatId: string;
}
export interface NodeExecution {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  chat: ChatRef | null;
}
export interface AskOption {
  key: string;
  label: string;
  danger: boolean;
  primary: boolean;
}
export interface AskResolution {
  key: string;
  label: string;
  by: string;
}
export interface Ask {
  id: string;
  projectId: string;
  ticketId: string | null;
  runId: string | null;
  nodeId: string | null;
  kind: string;
  title: string;
  detail: string;
  options: AskOption[];
  resolution: AskResolution | null;
}
export interface Evidence {
  id: string;
  projectId: string;
  ticketId: string | null;
  kind: string;
  title: string;
  content: string;
}
export interface ReviewComment {
  id: string;
  author: string;
  text: string;
}
export interface Review {
  id: string;
  projectId: string;
  ticketId: string | null;
  state: string;
  title: string;
  comments: ReviewComment[];
}
export interface Event {
  id: string;
  projectId: string;
  kind: string;
  text: string;
  timestamp: string;
}
export interface BoardColumn {
  label: string;
  tickets: Ticket[];
}
export interface BoardView {
  projectId: string;
  columns: BoardColumn[];
}
export interface InboxGroup {
  projectId: string;
  asks: Ask[];
}
export interface InboxView {
  groups: InboxGroup[];
}
export interface MapProject {
  project: Project;
  ticketCount: number;
  openAskCount: number;
  runningCount: number;
}
export interface MapView {
  projects: MapProject[];
}
export interface ProjectSnapshot {
  revision: number;
  project: Project;
  workflows: Workflow[];
  workflowVersions: WorkflowVersion[];
  tickets: Ticket[];
  dependencies: TicketDependency[];
  runs: Run[];
  nodeExecutions: NodeExecution[];
  asks: Ask[];
  evidence: Evidence[];
  reviews: Review[];
  events: Event[];
  board: BoardView;
}
export interface GlobalSnapshot {
  revision: number;
  map: MapView;
  inbox: InboxView;
}

/* ---------- stand-in: what the screens read that the model does not have yet (see DOMAIN.md, Gaps) ---------- */
export type ChatRecord = Agent;
export type DecisionRecord = WorldAsk;
export type RunRecord = WorldRun;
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
export interface ProjectMeta {
  id: string;
  name: string;
  /** The workflow document this project's board, lanes and views are drawn from, and the library workflow it was copied from. */
  workflowDoc: string;
  preset: string;
  /** Prefix for item ids ("DEP"), or a lane name when there is no tracker id. */
  idPrefix: string;
  started?: boolean;
  planned?: boolean;
}
/** What a decision's Evidence screen shows beyond the decision itself: structured, where the model keeps one `content` string. */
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
export interface LibraryWorkflow {
  id: string;
  space: string;
  name: string;
  label: string;
  from: string;
  skills: string[];
  latest: number;
  first: number;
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
  rules: { id: string; text: string }[];
}
export interface StandIn {
  spaces: SpaceRecord[];
  projectMeta: ProjectMeta[];
  /** Items by project id, as the prototype keeps them: step, flags, dependency, PR, asks, side-gate question. */
  items: Record<string, ItemRecord[]>;
  /** Project workflows as files, by document name. */
  workflows: Record<string, WorkflowFile>;
  library: { workflows: LibraryWorkflow[]; triggers: Trigger[]; links: Record<string, { workflow: string; version: number }> };
  chats: ChatRecord[];
  decisions: DecisionRecord[];
  runs: Record<string, RunRecord>;
  events: ActivityEvent[];
  metrics: Record<string, MetricRecord>;
  release: ReleaseRecord;
  banner: Banner | null;
  approvalRules: { id: string; text: string }[];
  canvas: { regions: CanvasRegion[]; size: { w: number; h: number } };
  /** The evidence behind one decision, structured; null when it has none. */
  evidence(decisionId: string): EvidenceRecord | null;
}

export interface Domain {
  /** How this data was made: "stand-in" for the synthetic world, "next" for Mast Next's own store. */
  readonly source: "stand-in" | "next";
  /** The time everything is shown relative to, in milliseconds. */
  readonly now: number;
  /** Mast Next's model: the map and the inbox across projects, and each project's snapshot. */
  core: { global: GlobalSnapshot; projects: Record<string, ProjectSnapshot> };
  standIn: StandIn;
}

/** What the screens can change. Every change goes through the store, never into the records. */
export interface DomainActions {
  /** Answer an ask with one of its options. */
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
export const openDecisions = (d: Domain) => d.standIn.decisions.filter((a) => !a.res);
/** The one-line state of everything: counts and the lamp. Read by the header, vitals and the chat cards. */
export function summary(d: Domain, win?: 1 | 2) {
  const ag = win ? d.standIn.chats.filter((a) => a.win === win) : d.standIn.chats;
  const working = ag.filter((a) => a.state !== "idle").length;
  const asks = openDecisions(d).length;
  const err = ag.some((a) => a.state === "error");
  const disk = d.standIn.metrics.disk?.value;
  const lamp: "error" | "needs" | "ready" | "working" | "idle" = err
    ? "error"
    : asks
      ? "needs"
      : d.standIn.release.restart === "ready"
        ? "ready"
        : working
          ? "working"
          : "idle";
  return { total: ag.length, working, asks, disk, lamp, release: d.standIn.release.restart };
}
/** One project's record, with its started and planned state. */
export const projectOf = (d: Domain, id: string) => d.standIn.projectMeta.find((p) => p.id === id);
