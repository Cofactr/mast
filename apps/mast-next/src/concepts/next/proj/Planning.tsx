import { isOpenPlanChange, openPlanChanges, useDomain, type PlanChange } from "../../../api/domain";
import { startChat } from "../../../acting/StartChat";
import { mastChatLink } from "../../../decide";
import { tabs } from "../tabs";
import "./planning.css";

/** What a plan change is doing: filed by a ticket chat, routed to the planner, or resolved with the planner's answer. */
const STATE: Record<PlanChange["state"], string> = { filed: "Filed", routed: "Routed to the planner", resolved: "Resolved" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A ticket the planner holds back, with the reason. State only: holding and resuming are the planner's. */
export function HeldBadge({ ticket, reason }: { ticket: string; reason: string }) {
  return (
    <span className="pl-held" data-testid={`held-${ticket}`} title={reason}>
      <b>Held</b>
      <span data-testid={`held-reason-${ticket}`}>{reason}</span>
    </span>
  );
}
/** The open plan changes of a project, or of one ticket; nothing when there are none. */
export function PlanChangeCount({ pid, ticket, testid }: { pid: string; ticket?: string; testid: string }) {
  const w = useDomain();
  const n = openPlanChanges(w, pid, ticket).length;
  if (n === 0) return null;
  return (
    <span className="pl-count" data-testid={testid} data-count={n} title={`${plural(n, "plan change", "plan changes")} open`}>
      {plural(n, "plan change", "plan changes")}
    </span>
  );
}
/** One plan change: its ticket, summary, state and the planner's response. Display only. */
export function PlanChangeCard({ change, titleOf }: { change: PlanChange; titleOf?: (ticket: string) => string | undefined }) {
  const title = titleOf?.(change.ticketId);
  return (
    <article className="pl-card" data-testid={`plan-change-${change.id}`} data-state={change.state}>
      <header>
        <b data-testid={`plan-change-ticket-${change.id}`}>{change.ticketId}</b>
        {title && <span className="mut">{title}</span>}
        <span className={`pl-state ${change.state}`} data-testid={`plan-change-state-${change.id}`}>
          {STATE[change.state]}
        </span>
      </header>
      <p data-testid={`plan-change-summary-${change.id}`}>{change.summary}</p>
      {change.plannerResponse && (
        <p className="pl-response" data-testid={`plan-change-response-${change.id}`}>
          <b>Planner</b> {change.plannerResponse}
        </p>
      )}
    </article>
  );
}
/** The project hub's plan-change feed: every plan change of the project, open ones first. */
export function PlanChangeFeed({ pid }: { pid: string }) {
  const w = useDomain();
  const all = w.standIn.planChanges[pid] ?? [];
  if (all.length === 0) return null;
  const titles = new Map((w.standIn.items[pid] ?? []).map((i) => [i.id, i.title]));
  const sorted = [...all.filter(isOpenPlanChange), ...all.filter((c) => !isOpenPlanChange(c))];
  const open = all.filter(isOpenPlanChange).length;
  return (
    <section className="pl-feed" data-testid="plan-change-feed" data-open={open} aria-label="Plan changes">
      <h3>
        Plan changes <small>{open} open</small>
      </h3>
      {sorted.map((c) => (
        <PlanChangeCard key={c.id} change={c} titleOf={(t) => titles.get(t)} />
      ))}
    </section>
  );
}
/** The project's planner chat, pinned in the project: one link that opens it. */
export function PlannerLink({ pid }: { pid: string }) {
  const w = useDomain();
  const planner = w.standIn.planners[pid];
  if (!planner) return null;
  const chat = w.core.global.chats.find((c) => c.id === planner.chatId);
  return (
    <button
      className="pl-planner"
      data-testid="planner-chat"
      title="The planning chat stays open for the whole project"
      onClick={() => tabs.open(`chat:${planner.chatId}`)}
    >
      <span className="pl-pin" aria-hidden="true">
        ⌖
      </span>
      Planner{chat ? ` · ${chat.name}` : ""}
    </button>
  );
}
/** The open plan changes and held tickets of a project's Inbox group, from the group's own records. Display only. */
export function InboxPlanChanges({ pid }: { pid: string }) {
  const w = useDomain();
  const group = w.core.global.inbox.groups.find((g) => g.projectId === pid);
  const changes = (group?.planChanges ?? w.standIn.planChanges[pid] ?? []).filter(isOpenPlanChange);
  const held = group?.heldTickets ?? [];
  if (changes.length === 0 && held.length === 0) return null;
  const titles = new Map((w.standIn.items[pid] ?? []).map((i) => [i.id, i.title]));
  return (
    <div className="pl-inbox" data-testid={`ix-plan-${pid}`}>
      {held.map((t) => (
        <p key={t.id} className="mut">
          <b>{t.id}</b> {t.title}
          {t.hold && <HeldBadge ticket={`inbox-${t.id}`} reason={t.hold.reason} />}
        </p>
      ))}
      {changes.map((c) => (
        <PlanChangeCard key={c.id} change={c} titleOf={(t) => titles.get(t)} />
      ))}
    </div>
  );
}

/**
 * The first prompt of a new chat on a project's plan: what the planning work is and where its plan and decision sheet are. The plan and
 * the sheet live with the planner chat, so the prompt points at it, and lists the plan and sheet records the store holds for the project.
 */
export function planPrompt(w: ReturnType<typeof useDomain>, pid: string): string {
  const planner = w.standIn.planners[pid];
  const snap = w.core.projects[pid];
  const name = w.standIn.projectMeta.find((p) => p.id === pid)?.name ?? pid;
  const chat = planner && w.core.global.chats.find((c) => c.id === planner.chatId);
  const records = (snap?.evidence ?? []).filter((e) => !e.ticketId && (e.details?.kind === "planSteps" || e.details?.kind === "sheetRows"));
  return [
    `Continue the planning work on ${name}.`,
    planner ? `The current plan and decision sheet are in the planner chat${chat ? ` "${chat.name}"` : ""}: ${mastChatLink(planner.chatId)}. That chat keeps running; this one is separate.` : "",
    ...records.map((e) => `${e.details?.kind === "planSteps" ? "Plan" : "Decision sheet"}: ${e.title}`),
  ]
    .filter(Boolean)
    .join("\n");
}
/** Starts a new chat on the project's plan. The planner chat is only read: it keeps running, and nothing here compacts or hands it off. */
export function NewChatOnPlan({ pid }: { pid: string }) {
  const w = useDomain();
  const planner = w.standIn.planners[pid];
  if (!planner) return null;
  return (
    <button
      className="btn sm pl-newchat"
      data-testid="new-chat-on-plan"
      title="Start a chat on this plan. The planner chat keeps running."
      onClick={() => startChat.open({ kind: "project", id: pid }, { prompt: planPrompt(w, pid), parentRunId: planner.runId })}
    >
      New chat on this plan
    </button>
  );
}
