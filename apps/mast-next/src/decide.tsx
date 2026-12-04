import { bridge, resolvedLocal } from "./api/bridge";
import { domainNow } from "./api/domain";

/** Mast Next is read-only in v1: a decision is made in Mast itself. This builds the deep link for an ask. */
export function chatIdForAsk(askId: string): string | undefined {
  const w = domainNow();
  const a = w.standIn.decisions.find((x) => x.id === askId);
  if (!a) return undefined;
  const byName = w.standIn.chats.find((x) => x.name === a.owner || x.id === a.owner);
  if (byName) return byName.id;
  if (a.project) return `orch-${a.project}`;
  return w.standIn.chats[0]?.id;
}
/** The link that opens a decision in Mast. From the bridge it is the engine's own deep link, or null when none is available. */
export const mastLink = (askId: string): string | null => {
  if (resolvedLocal.links[askId]) return resolvedLocal.links[askId];
  const d = bridge.get().snapshot.decisions.find((x) => x.id === askId);
  if (d) return d.deepLink?.url ?? null;
  const chat = chatIdForAsk(askId);
  return chat ? `mast://open/chat/${chat}` : `mast://open/item/${askId}`;
};
/** What the decision asks of you, as a verb: "Merge", "Review", "Answer", "Decide". "in Mast" is said once, on the focused card. */
export function verbFor(askId: string): string {
  const d = bridge.get().snapshot.decisions.find((x) => x.id === askId);
  const a = domainNow().standIn.decisions.find((x) => x.id === askId);
  const text = a?.title ?? d?.text ?? "";
  const ids = d?.options.map((o) => o.id) ?? [];
  if (a?.kind === "Ready to merge" || /^Ready to merge/i.test(text)) return "Merge";
  if (a?.cat === "review" || ids.includes("changesRequested")) return "Review";
  if (a?.cat === "choose") return "Choose";
  if (ids.includes("answered") || (a?.kind === "Question" && a.cat !== "approve")) return "Answer";
  if (a?.kind === "Approval" || ids.includes("approved")) return "Approve";
  return "Decide";
}
/** The deep link for a chat tab. */
export const mastChatLink = (chatId: string) => `mast://open/chat/${chatId}`;

/** The one decision button of the read-only app: a link into Mast. */
export function DecideLink({
  askId,
  label,
  className = "btn sm primary",
  testid,
  full,
}: {
  askId: string;
  label?: string;
  className?: string;
  testid?: string;
  /** The verb and where it happens: "Merge in Mast". */
  full?: boolean;
}) {
  const href = mastLink(askId);
  label ??= full ? `${verbFor(askId)} in Mast` : verbFor(askId);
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
