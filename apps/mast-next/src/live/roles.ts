/** A chat's role on a ticket, from its title: Review, Build, Plan, else Chat. */
export const roleOf = (title: string) =>
  /review/i.test(title) ? "Review" : /build|worker|implement/i.test(title) ? "Build" : /plan/i.test(title) ? "Plan" : "Chat";
/** Labels for a ticket's chats: roles, numbered when a role repeats. */
export function chatLabels(titles: string[]): string[] {
  const roles = titles.map(roleOf);
  const seen: Record<string, number> = {};
  return roles.map((r) => {
    seen[r] = (seen[r] ?? 0) + 1;
    return roles.filter((x) => x === r).length > 1 ? `${r} ${seen[r]}` : r;
  });
}
