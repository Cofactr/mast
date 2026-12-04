import type { Item } from "../api/contract";
import type { WorkTarget } from "../api/actions";

/** The setup a chat was last started with, so the next one on the same item, project or anywhere starts the same way. Kept in this browser only. */
export interface LastConfig {
  harness: string;
  model: string | null;
  reasoning: string | null;
  modelOptions: Record<string, string>;
  worktree: "new" | "shared";
}
const KEY = "mast-next:last-chat-config";
type Store = Record<string, LastConfig>;
const read = (): Store => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Store;
  } catch {
    return {};
  }
};
/** The keys a config is filed under: the item, then its project, then everything. */
const keys = (t: WorkTarget, items: Item[]): string[] => {
  const projectId = t.kind === "project" ? t.id : items.find((i) => i.id === t.id)?.projectId;
  return [...(t.kind === "item" ? [`item:${t.id}`] : []), ...(projectId ? [`project:${projectId}`] : []), "any"];
};
/** The most specific saved setup for this target: its item's, else its project's, else the last one anywhere. */
export function loadConfig(t: WorkTarget | null, items: Item[]): LastConfig | null {
  if (!t) return null;
  const s = read();
  for (const k of keys(t, items)) if (s[k]) return s[k];
  return null;
}
export function saveConfig(t: WorkTarget, items: Item[], c: LastConfig) {
  try {
    const s = read();
    for (const k of keys(t, items)) s[k] = c;
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage full or blocked: the next chat just starts from Mast's defaults
  }
}
