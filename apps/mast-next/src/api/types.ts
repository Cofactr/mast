import type { ItemSeed } from "../concepts/next/proj/sim";
import type { WfFile } from "../concepts/next/wf/schema";
import type { DefinitionLayout } from "../workflow/adapter.ts";
import type { Definition } from "../workflow/index.ts";
import type { World } from "../world";
import type { DecisionResult, Snapshot, Transcript, Vitals } from "./contract";
import type { ActionsApi } from "./actions";
import type { QueueApi } from "./queue";
import type { QueueActionResult, QueueSnapshot } from "./contract";
import type { ArtifactsApi } from "./artifacts";
import type { WorkspaceSearchEvent, WorkspaceSearchRequest } from "./contract-search";
import type { ArtifactAction, ArtifactActionResult, ArtifactDrift, ArtifactsSnapshot, ParsedArtifactContent } from "./contract-artifacts";
import type { StreamMessage } from "./stream";

/**
 * Not served by the bridge in slice 1. The views that need more than the contract gives (workflow definitions for the Graph and the
 * four setup views, item steps for the full Board, rich chat and ask detail) read it from here. Only the mock provides it.
 * Without it the Board uses derived columns and the other views say "Open in Mast".
 */
export interface Extras {
  world: World;
  /** Items by project id, with the workflow step each one is at. */
  items: Record<string, ItemSeed[]>;
  /** Workflow definitions by document name, in the workflow module's format. */
  workflows: Record<string, Definition>;
  /** The drawing of each definition: node positions and any hand-tuned canvas hints. */
  layouts?: Record<string, DefinitionLayout>;
}

/** Read-only access to Mast, shaped like the bridge. The UI never writes; decisions are deep links into Mast. */
export interface MastApi {
  getSnapshot(): Promise<Snapshot>;
  getVitals(): Promise<Vitals>;
  /** Absent or null when the bridge has nothing beyond the contract. */
  getExtras?(): Promise<Extras | null>;
  /** Stream one chat's transcript while its tab is open. Returns a function that stops the stream. */
  watchTranscript?(chatId: string, callback: (transcript: Transcript) => void): () => void;
  /** Resolve a decision with one of its options. A destructive first press returns confirmationRequired; the same press again resolves. */
  resolveDecision?(decisionId: string, optionId: string, note?: string): Promise<DecisionResult>;
  /** Writes: chats, messages and items. Absent when the bridge cannot act. Used only with Read-only off. */
  actions?: ActionsApi;
  /** Messages queued behind a busy agent: list, edit under a lease, reorder, remove, send now, steer. Absent until the bridge has them. */
  queue?: QueueApi;
  /** The bridge's queue read, with Read-only on or off. */
  watchQueue?(chatId: string, callback: (queue: QueueSnapshot) => void): () => void;
  moveQueuedMessage?(chatId: string, id: string, toIndex: number): Promise<QueueActionResult>;
  removeQueuedMessage?(chatId: string, id: string): Promise<QueueActionResult>;
  sendQueuedMessageNow?(chatId: string, id: string): Promise<QueueActionResult>;
  steerQueuedMessageNow?(chatId: string, id: string): Promise<QueueActionResult>;
  /** Decision sheets, plans and option pages, with their writes. Absent until the bridge serves them; the views then say "Use Mast". */
  artifacts?: ArtifactsApi;
  /** The bridge's artifact reads: parsed content, drift, and a per-space stream with comments. */
  getParsedArtifactContent?(artifactId: string): Promise<ParsedArtifactContent>;
  /** Search a chat's checkout. Each call is one search stream; the returned function stops it. The bridge applies the debounce. */
  watchWorkspaceSearch?(
    request: WorkspaceSearchRequest,
    onEvent: (event: WorkspaceSearchEvent) => void,
    onError: (error: string) => void,
  ): () => void;
  getArtifactDrift?(artifactId: string): Promise<ArtifactDrift>;
  artifactAction?(action: ArtifactAction): Promise<ArtifactActionResult>;
  watchArtifacts?(spaceId: string, callback: (snapshot: ArtifactsSnapshot) => void): () => void;
  /** Turn read-only on or off. Resolves once Mast has accepted it. */
  setReadOnly?(readOnly: boolean): Promise<void>;
  /** A full snapshot replaces state; in patch mode, sequenced patches update it. Returns a function that stops the subscription. */
  subscribe(callback: (message: StreamMessage) => void): () => void;
}

/** What the screens read, after the contract is adapted. */
export interface ViewModel {
  snapshot: Snapshot;
  vitals: Vitals;
  world: World;
  items: Record<string, ItemSeed[]>;
  workflows: Record<string, WfFile>;
  /** False when the bridge gave no workflow definitions. */
  hasWorkflows: boolean;
}
