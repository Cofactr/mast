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
import type { Agent, Ask as WorldAsk, Ev, Metric, Run as WorldRun } from "../world";
import type { ItemSeed } from "../concepts/next/proj/sim";
import type { WfFile } from "../concepts/next/wf/schema";
import type { RegionDef } from "../concepts/canvas/layout";
import type { DFile } from "../concepts/common/data";
import type { Definition, Layout } from "../workflow/index";

/* ---------- core: the model's generated types (src/api/generated, from crates/next-core). Not edited by hand. ---------- */
export type { Project } from "./generated/Project";
export type { Chat } from "./generated/Chat";
export type { ChatState } from "./generated/ChatState";
export type { MapLayout } from "./generated/MapLayout";
export type { MapRegion } from "./generated/MapRegion";
export type { MapPosition } from "./generated/MapPosition";
export type { RunState } from "./generated/RunState";
export type { NodeState } from "./generated/NodeState";
export type { Workflow } from "./generated/Workflow";
export type { WorkflowVersion } from "./generated/WorkflowVersion";
export type { Ticket } from "./generated/Ticket";
export type { TicketHold } from "./generated/TicketHold";
export type { PlanChange } from "./generated/PlanChange";
export type { PlanChangeState } from "./generated/PlanChangeState";
export type { ChatSession } from "./generated/ChatSession";
export type { TicketStatus } from "./generated/TicketStatus";
export type { TicketDependency } from "./generated/TicketDependency";
export type { Run } from "./generated/Run";
export type { ChatRef } from "./generated/ChatRef";
export type { NodeExecution } from "./generated/NodeExecution";
export type { AskOption } from "./generated/AskOption";
export type { AskResolution } from "./generated/AskResolution";
export type { Ask } from "./generated/Ask";
export type { Evidence } from "./generated/Evidence";
export type { ReviewComment } from "./generated/ReviewComment";
export type { Review } from "./generated/Review";
export type { Event } from "./generated/Event";
export type { BoardColumn } from "./generated/BoardColumn";
export type { BoardView } from "./generated/BoardView";
export type { InboxGroup } from "./generated/InboxGroup";
export type { InboxView } from "./generated/InboxView";
export type { MapProject } from "./generated/MapProject";
export type { MapView } from "./generated/MapView";
export type { ProjectSnapshot } from "./generated/ProjectSnapshot";
export type { GlobalSnapshot } from "./generated/GlobalSnapshot";
import type { GlobalSnapshot } from "./generated/GlobalSnapshot";
import type { ProjectSnapshot } from "./generated/ProjectSnapshot";
import type { Ask } from "./generated/Ask";
import type { Ticket } from "./generated/Ticket";
import type { TicketStatus } from "./generated/TicketStatus";

/* ---------- stand-in: what the screens read that the model does not have yet (see DOMAIN.md, Gaps) ---------- */
export type ChatRecord = Agent;
export type DecisionRecord = WorldAsk;
export type RunRecord = WorldRun;
export type MetricRecord = Metric;
export type ActivityEvent = Ev;
export type ItemRecord = ItemSeed;
export type WorkflowFile = WfFile;
export type CanvasRegion = RegionDef;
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
  findings?: { id: string; file: string; line: number; text: string; real: boolean }[];
  planSteps?: string[];
}
export interface LibraryWorkflow {
  id: string;
  space: string;
  name: string;
  label: string;
  from: string;
  latest: number;
  first: number;
  versions: Record<number, WorkflowFile>;
  usedBy: string[];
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
  library: { workflows: LibraryWorkflow[]; links: Record<string, { workflow: string; version: number }> };
  chats: ChatRecord[];
  /** Plan changes by project id, as the store holds them: filed, routed or resolved. */
  planChanges: Record<string, import("./generated/PlanChange").PlanChange[]>;
  /** The planner chat of each project, from its chat sessions; absent when the project has none. */
  planners: Record<string, { chatId: string; chatKey: string; runId: string } | undefined>;
  decisions: DecisionRecord[];
  runs: Record<string, RunRecord>;
  events: ActivityEvent[];
  metrics: Record<string, MetricRecord>;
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
  approvePlan(id: string, expected: import("./generated/ProposedTicket").ProposedTicket[], expectedTurn: string | null, tickets: import("./generated/ProposedTicket").ProposedTicket[]): Promise<{ status: "done" | "confirmationRequired" }>;
  requestPlanRevision(id: string, expected: import("./generated/ProposedTicket").ProposedTicket[], expectedTurn: string | null, action: "reject" | "changes", note: string): Promise<void>;
  /** Answer an ask with one of its options. */
  /** The first press of a destructive ask answers confirmationRequired; the same press again, with the same operation id, confirms. Rejects with the bridge's failure. */
  resolveDecision(id: string, optionKey: string, by: string): Promise<{ status: "done" | "confirmationRequired" }>;
  startProject(id: string): void;
  planProject(id: string): void;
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
  const lamp: "error" | "needs" | "working" | "idle" = err ? "error" : asks ? "needs" : working ? "working" : "idle";
  return { total: ag.length, working, asks, disk, lamp };
}
/** One project's record, with its started and planned state. */
export const projectOf = (d: Domain, id: string) => d.standIn.projectMeta.find((p) => p.id === id);
/** A plan change is open until the planner has resolved it. */
export const isOpenPlanChange = (c: { state: string }) => c.state !== "resolved";
/** Open plan changes of a project, or of one ticket of it. */
export const openPlanChanges = (d: Domain, pid: string, ticketId?: string) =>
  (d.standIn.planChanges[pid] ?? []).filter((c) => isOpenPlanChange(c) && (ticketId === undefined || c.ticketId === ticketId));
/** The domain when a store has been set, for code that can run before startup finishes. */
export const domainIfReady = (): Domain | null => current?.get() ?? null;
