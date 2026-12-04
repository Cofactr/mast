import type { ItemSeed } from "../concepts/next/proj/sim";
import type { WfFile } from "../concepts/next/wf/schema";
import type { World } from "../world";

/** What the Mast Next UI reads: the world of chats and asks, the items of each project, and each project's workflow file. Plain and serialisable. */
export interface ViewModel {
  world: World;
  /** Items by project id. */
  items: Record<string, ItemSeed[]>;
  /** Workflow files by document name. */
  workflows: Record<string, WfFile>;
}

/** Read-only access to Mast. The UI never writes; decisions are deep links into Mast. */
export interface MastApi {
  readModel(): Promise<ViewModel>;
  /** Called with the new model whenever anything changes. Returns a function that stops the subscription. */
  subscribe(callback: (model: ViewModel) => void): () => void;
}
