import type { Chat } from "../../api/generated/Chat";

const cache = new WeakMap<Chat[], ReadonlyMap<string, number>>();
/** Count once per snapshot, even when every project renders its own map region. */
export function workingChatsByProject(chats: Chat[]): ReadonlyMap<string, number> {
  const cached = cache.get(chats);
  if (cached) return cached;
  const counts = new Map<string, number>();
  for (const chat of chats) {
    if (chat.projectId && chat.state === "working" && !chat.waitingOnAskId) counts.set(chat.projectId, (counts.get(chat.projectId) ?? 0) + 1);
  }
  cache.set(chats, counts);
  return counts;
}
