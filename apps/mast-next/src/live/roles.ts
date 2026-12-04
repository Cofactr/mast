import { ago } from "./time";
/** A chat's role on a ticket, from its title: Review, Build, Plan, else Chat. */
export const roleOf = (title: string) =>
  /review/i.test(title) ? "Review" : /build|worker|implement/i.test(title) ? "Build" : /plan/i.test(title) ? "Plan" : "Chat";
/** Labels for a ticket's chats: role and age ("Build · 2 d"), numbered only when two read the same. */
export function chatLabels(chats: { title: string; at: number | null }[]): string[] {
  const base = chats.map((c) => (c.at ? `${roleOf(c.title)} · ${ago(c.at)}` : roleOf(c.title)));
  const seen: Record<string, number> = {};
  return base.map((b) => {
    seen[b] = (seen[b] ?? 0) + 1;
    return base.filter((x) => x === b).length > 1 ? `${b} (${seen[b]})` : b;
  });
}
