import type { Definition, Layout } from "../workflow/index";
export type { ArtifactContent, ReviewEvidence, ReviewFile } from "./contract-review";

/** Read-only bridge contract. All IDs and links come from the engine. */
export interface Space {
  id: string;
  name: string;
}
export interface Project {
  id: string;
  spaceId: string;
  name: string;
  workflow?: ProjectWorkflow;
}
export interface ProjectWorkflow {
  name: string;
  definitionId: string;
  version: number;
  latestVersion: number;
  hasOverrides: boolean;
  definition: Definition;
  problems: WorkflowProblem[];
  layout?: Layout;
}
export interface WorkflowProblem {
  code: string;
  node: string | null;
  message: string;
}
export interface WorkOutlineActor {
  kind: "user" | "agent" | "system";
  deviceId: string;
  chatId?: string;
  messageId?: string;
}
export interface WorkflowStep {
  nodeId: string;
  updatedAt: number;
  setBy: WorkOutlineActor;
}
export interface ExternalReference {
  kind: string;
  url: string;
  label: string | null;
}
export interface Item {
  id: string;
  spaceId: string;
  projectId: string | null;
  parentId: string | null;
  depth: number;
  isProject: boolean;
  /** Unix milliseconds. The engine does not currently expose completion time. */
  completedAt: number | null;
  createdAt: number;
  title: string;
  status: string;
  statusLabel: string;
  externalReferences: ExternalReference[];
  chatIds: string[];
  itemUrl: string | null;
  /** Mast's internal reference, not an externally clickable URL. */
  itemRef: string | null;
  workflowStep?: WorkflowStep | null;
}
export type DecisionLinkTarget =
  | { type: "artifact" | "chat"; id: string }
  | { type: "url" | "pr"; url: string }
  | { type: "file"; path: string; line?: number }
  | { type: "diff"; branch?: string };
export interface DecisionLink {
  label: string;
  target: DecisionLinkTarget;
}
export interface DecisionFact {
  label: string;
  value: string;
}
export interface Decision {
  id: string;
  itemId: string;
  itemTitle: string | null;
  createdAt: number;
  chatId: string | null;
  kind: string;
  text: string;
  info: string | null;
  links: DecisionLink[];
  facts: DecisionFact[];
  revision: string;
  options: DecisionOption[];
  deepLink: DecisionDeepLink;
}
export interface DecisionOption {
  id: string;
  label: string;
  detail: string | null;
}
export interface DecisionDeepLink {
  kind: "originChat" | "ancestorChat" | "projectCoordinator" | "unavailable";
  chatId: string | null;
  url: string | null;
  note: string | null;
}
export interface Chat {
  id: string;
  title: string;
  displayTitle: string;
  status: string;
  model: string | null;
  harness: string | null;
  parentId: string | null;
  lastActivityAt: number | null;
  isActive: boolean;
  deepLink: string | null;
}
export interface Account {
  id: string;
  name: string;
  harness: string;
  usagePercent: number | null;
  usage: number | null;
  usageUnavailableReason: string | null;
  /** The engine does not retain usage history; the bridge returns null. */
  usageHistory: number[] | null;
}
/** Resolutions use the outline's bounded history. Item completion uses the observation time. Chat finishes require a new successful-turn marker in the same working-to-idle frame. Transitions are observed only while the bridge runs; PR merge events are unavailable. */
export interface RecentEntry {
  id: string;
  at: number;
  kind: "decisionResolved" | "itemStatusChanged" | "chatFinished";
  title: string;
  projectId: string | null;
  itemId: string | null;
  chatId: string | null;
  deepLink: string | null;
  outcome: string | null;
  via: string | null;
}
export interface Snapshot {
  connection: ConnectionStatus;
  ready: boolean;
  readOnly: boolean;
  /** Sources still awaiting their first valid frame: spaces, chats, sessions, or outline:<spaceId>. */
  loading: string[];
  spaces: Space[];
  projects: Project[];
  items: Item[];
  decisions: Decision[];
  chats: Chat[];
  accounts: Account[];
  recent: RecentEntry[];
}
export type ConnectionStatus = "connected" | "reconnecting" | "offline";
export interface DecisionResult {
  status: "resolved" | "confirmationRequired";
}
/** Base64-encoded image bytes; retain uploadId for retries of the same message. */
export interface ComposerAttachment { uploadId: string; fileName: string; data: string }
export interface SendMessageInput { chatId: string; text: string; messageId: string; attachments?: ComposerAttachment[] }
export interface SendMessageResult { status: "sent" | "queued" }
export interface InterruptChatResult { status: "confirmationRequired" | "stopped" }
export interface RetryErroredTurnResult { retried: boolean }
export interface InterruptedRun { chatId: string; interruptedAtMs: number; outcome: "resumed" | "exhausted" | "stale" }
export interface ResumeInterruptedRunResult { resumed: boolean }
export type QueueDeliveryGate =
  | { kind: "editing"; leaseId: string; ownerDeviceId: string; ownerInstanceId: string; acquiredAtMs: number; expiresAtMs: number; baseTextHash: string }
  | { kind: "reviewRequired"; previousLeaseId: string; ownerDeviceId: string; sinceMs: number; baseTextHash: string }
  | { kind: "instructionContextResetRequired"; harness: HarnessId; revisionId: string; revisionHash: string; previousRevisionId?: string; sinceMs: number };
export interface QueuedMessage { id: string; text: string; attachments?: string[]; holdForTurnEnd?: boolean; issuedBy: string; issuedAt: number; editedAt?: number; deliveryGate?: QueueDeliveryGate }
export interface RejectedQueueSend { commandId: string; messageId: string; issuedAt: number; message: string; request: Record<string, unknown>; outcome: { code: "instructionContextResetRequired" | "instructionHostUnsupported" } & Record<string, unknown> }
export interface QueueSnapshot { chatId: string; items: QueuedMessage[]; rejectedSends: RejectedQueueSend[] }
export type QueueEditResult = { outcome: "acquired"; leaseId: string; text: string; expiresAtMs: number } | { outcome: "locked" | "missing" | "renewed" | "committed" | "cancelled" | "discarded" | "released" | "lost" | "conflict" | "confirmationRequired"; currentText?: string; expiresAtMs?: number };
export type QueueEditAction = "commit" | "cancel" | "discard";
export interface QueueActionResult { status: "confirmationRequired" | "done"; applied?: boolean }
export interface UserInputAnswer { questionId: string; labels: string[] }
export interface RespondToInput { chatId: string; requestId: string; answers: UserInputAnswer[] }
export interface RespondToInputResult { status: "sent" }
export type HarnessId = "claude-code" | "codex" | "cursor" | "devin" | "grok" | "hermes" | "pi" | "opencode" | "antigravity" | "mock";
export type ReasoningLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "ultracode" | "ultrathink";
export interface HarnessDescriptor { id: HarnessId; name: string; installed: boolean; enabled?: boolean | null; reasoningLevels: ReasoningLevel[]; supportsSteering: boolean; steeringMode: string; canInstall: boolean }
export interface ModelOption { id: string; label: string; choices: { id: string; label: string }[]; defaultChoice: string }
export interface ModelDescriptor { id: string; label: string; description?: string; reasoningLevels: ReasoningLevel[]; options: ModelOption[] }
export interface ChatConfiguration { harness: HarnessId; model: string | null; reasoning: ReasoningLevel | null; modelOptions: Record<string, string>; sandbox: "workspace-write"; autoApprove: boolean }
export type WorktreeChoice = { type: "createNew"; name: string } | { type: "useExisting"; worktreeId: string; worktreePath: string };
export interface StartChatInput { itemId: string; prompt: string; config: ChatConfiguration; worktree?: WorktreeChoice | null; operationId: string; accountId?: string | null }
export interface StartChatResult { chatId: string; messageId: string; commandId: string; executionRoot: string; state: "queued" | "started" | "rejected"; detail?: string; revisionId?: string; applicationId?: string }
export interface ItemActionResult { status: "done" | "confirmationRequired"; itemId?: string | null }
export interface ActionFailure { code: "readOnly" | "failed"; message: string }
export interface DecisionActions {
  setReadOnly(readOnly: boolean): Promise<void>;
  resolveDecision(decisionId: string, optionId: string, note?: string): Promise<DecisionResult>;
}
/** A delta replaces the snapshot; this keeps reconnects and missed events unambiguous. */
export interface SnapshotDelta {
  snapshot: Snapshot;
}
/** A new stream starts with a full snapshot. Set MAST_NEXT_DELTA_MODE=legacy for unsequenced full snapshots. */
export interface SnapshotMessage {
  contractVersion: 1;
  type: "snapshot";
  seq: number;
  snapshot: Snapshot;
}
export interface EntityUpserts {
  projects: Project[];
  items: Item[];
  decisions: Decision[];
  chats: Chat[];
  accounts: Account[];
  recent: RecentEntry[];
}
export interface EntityRemoves {
  projects: string[];
  items: string[];
  decisions: string[];
  chats: string[];
  accounts: string[];
  recent: string[];
}
export interface SnapshotMetadata {
  connection: ConnectionStatus;
  ready: boolean;
  readOnly: boolean;
  loading: string[];
  spaces: Space[];
}
/** Apply only when seq is the previous seq plus one; reconnect to recover a gap. */
export interface PatchMessage {
  contractVersion: 1;
  type: "patch";
  seq: number;
  upserts: EntityUpserts;
  removes: EntityRemoves;
  metadata: SnapshotMetadata;
}
export interface Transcript {
  chatId: string;
  messages: unknown[];
  historyPending: boolean;
}
export interface Vitals {
  working: number;
  waiting: number;
  idle: number;
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  diskFreeBytes: number | null;
  accounts: Account[];
}
/** Board columns are derived from item status and open request kinds until workflow definitions are available. */
export function decideInMast(_chatId: string | null, _itemUrl: string | null): string | null {
  // The UI should use Decision.deepLink.url. A workspace locator is required.
  return null;
}
