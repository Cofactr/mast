/**
 * Messages waiting for an agent's turn to end, and what can be done to them. Defined here until the bridge's queue functions land; one
 * adapter will turn those into this, and the views will not change. Modelled on the desktop app's queue: an edit holds a lease that keeps
 * the row from being sent, and an expired lease leaves the row waiting for review rather than sending it.
 */
import type { Attachment } from "./actions";

export type QueueGate =
  | { kind: "editing"; leaseId: string; expiresAtMs: number }
  /** An edit was left open and ran out: the row will not send until someone looks at it. */
  | { kind: "reviewRequired" }
  /** The agent needs a fresh session for this row; Mast asks before starting one. */
  | { kind: "contextReset" };
export interface QueuedMessage {
  id: string;
  text: string;
  /** How many images go with it. */
  attachments: number;
  attachmentPaths?: string[];
  /** Not steered into a running turn on its own; waits for the turn to end or for Send now or Steer. */
  holdForTurnEnd: boolean;
  issuedAt: number;
  editedAt?: number | null;
  gate?: QueueGate | null;
}
/** A send Mast refused after it was queued, with what it said. */
export interface RejectedSend {
  id: string;
  issuedAt: number;
  message: string;
}
export interface QueueState {
  rows: QueuedMessage[];
  rejected: RejectedSend[];
}
export interface QueueApi {
  /** False while the bridge can only read the queue: the views list it and say "Use Mast" for changes. */
  canWrite?: boolean;
  /** False while the bridge has no edit lease: Edit says "Use Mast" and the rest works. */
  canEdit?: boolean;
  /** Calls back with the whole queue now and whenever it changes. Returns a function that stops. */
  watch(chatId: string, callback: (state: QueueState) => void): () => void;
  /** Take the edit lease on a row. The row will not be sent while it is held. */
  beginEdit(chatId: string, id: string): Promise<{ leaseId: string; text: string }>;
  renewEdit?(chatId: string, id: string, leaseId: string): Promise<void>;
  /** Save the edit and release the lease. Empty text deletes the row. Refused when the lease ran out. */
  finishEdit(chatId: string, id: string, leaseId: string, text: string, retainedAttachments?: string[], addedAttachments?: Attachment[]): Promise<void>;
  /** Release the lease without a change. */
  cancelEdit(chatId: string, id: string, leaseId: string): Promise<void>;
  move(chatId: string, id: string, toIndex: number): Promise<void>;
  /** The first call asks; the same call again removes the row. */
  remove(chatId: string, id: string): Promise<{ status: "confirmationRequired" | "done" }>;
  /** Stop the running turn and send this now. The first call asks; the same call again goes ahead. */
  sendNow(chatId: string, id: string): Promise<{ status: "confirmationRequired" | "sent" }>;
  /** Add this to the running turn. */
  steer(chatId: string, id: string): Promise<void>;
}
