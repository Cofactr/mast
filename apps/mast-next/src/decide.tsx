import { bridge, resolvedLocal } from "./api/bridge";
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
/** The link that opens a decision in Mast. From the bridge it is the engine's own deep link, or null when none is available. */
export const mastLink = (askId: string): string | null => {
  if (resolvedLocal.links[askId]) return resolvedLocal.links[askId];
  const d = bridge.get().snapshot.decisions.find((x) => x.id === askId);
  if (d) return d.deepLink?.url ?? null;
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
  const href = mastLink(askId);
  if (!href) {
    const note = bridge.get().snapshot.decisions.find((x) => x.id === askId)?.deepLink?.note;
    return (
      <span
        className={`${className} disabled`}
        aria-disabled="true"
        title={note ?? "Mast can’t open this one from here."}
        data-testid={testid ?? `decide-${askId}`}
      >
        {label}
      </span>
    );
  }
  return (
    <a className={className} href={href} data-testid={testid ?? `decide-${askId}`} onClick={(e) => e.stopPropagation()}>
      {label}
    </a>
  );
}
