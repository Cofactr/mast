import { bridge } from "./api/bridge";
import { decideInMast } from "./api/contract";
import { store } from "./world";

/** Mast Next is read-only in v1: a decision is made in Mast itself. This builds the deep link for an ask. */
export function chatIdForAsk(askId: string): string | undefined {
  const w = store.get();
  const a = w.asks.find((x) => x.id === askId);
  if (!a) return undefined;
  const byName = w.agents.find((x) => x.name === a.owner || x.id === a.owner);
  if (byName) return byName.id;
  if (a.project) return `orch-${a.project}`;
  return w.agents[0]?.id;
}
export const mastLink = (askId: string) => {
  const { snapshot } = bridge.get();
  const d = snapshot.decisions.find((x) => x.id === askId);
  if (d) {
    const link = decideInMast(d.chatId, snapshot.items.find((i) => i.id === d.itemId)?.itemUrl ?? null);
    if (link) return link;
  }
  const chat = chatIdForAsk(askId);
  return chat ? `mast://open/chat/${chat}` : `mast://open/item/${askId}`;
};
/** The deep link for a chat tab. */
export const mastChatLink = (chatId: string) => `mast://open/chat/${chatId}`;

/** The one decision button of the read-only app: a link into Mast. */
export function DecideLink({
  askId,
  label = "Decide in Mast",
  className = "btn sm primary",
  testid,
}: {
  askId: string;
  label?: string;
  className?: string;
  testid?: string;
}) {
  return (
    <a className={className} href={mastLink(askId)} data-testid={testid ?? `decide-${askId}`} onClick={(e) => e.stopPropagation()}>
      {label}
    </a>
  );
}
