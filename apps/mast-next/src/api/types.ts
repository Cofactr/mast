import type { ActionsApi } from "./actions";
import type { QueueApi } from "./queue";
import type { ArtifactsApi } from "./artifacts";
import type { Vitals } from "./contract";
import type { WorkspaceSearchEvent, WorkspaceSearchRequest } from "./contract-search";

/**
 * What the host gives the screens beyond the domain: the writes the store backs, the queue, and the read-only switch. Mast Next's own
 * bridge provides it (start-next.ts). The walkthrough has none, so its actions say they are not available.
 */
export interface MastApi {
  getVitals(): Promise<Vitals>;
  /** Writes: chats, messages and runs. Used only with Read-only off. */
  actions?: ActionsApi;
  /** Messages queued behind a busy agent. Read only for now. */
  queue?: QueueApi;
  /** Decision sheets, plans and option pages: not served by the store yet. */
  artifacts?: ArtifactsApi;
  /** Search a chat's checkout: not served by the store yet. */
  watchWorkspaceSearch?(
    request: WorkspaceSearchRequest,
    onEvent: (event: WorkspaceSearchEvent) => void,
    onError: (error: string) => void,
  ): () => void;
  /** Turn read-only on or off. Resolves once Mast has accepted it. */
  setReadOnly?(readOnly: boolean): Promise<void>;
}
