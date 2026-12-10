import type { Domain } from "../../../api/domain";

type Chats = Domain["core"]["global"]["chats"];
const indexes = new WeakMap<Chats, Map<string, Chats[number]>>();

/** The chat snapshot changes identity on update; index it once for all projects. */
export function plannerState(chats: Chats, chatId?: string): string | undefined {
  if (!chatId) return undefined;
  let index = indexes.get(chats);
  if (!index) {
    index = new Map(chats.map((chat) => [chat.id, chat]));
    indexes.set(chats, index);
  }
  return index.get(chatId)?.state;
}
