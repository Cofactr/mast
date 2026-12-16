import { ItemActions } from "../../../acting/ItemActions";
import { TicketChoice } from "../../../acting/TicketChoice";
import { HeldBadge, PlanChangeCount } from "./Planning";
import { VerbPill } from "../../../dots";
import { Icon } from "../../../ui";
import { useState } from "react";
import { bridge } from "../../../api/bridge";
import { useDomain } from "../../../api/domain";
import { runStatusesOf } from "../../../api/domain-next";
import { tabs } from "../tabs";
import { startChat } from "../../../acting/StartChat";
import { runIndex } from "./run-index";
import { useProject, type Cell, type Stage } from "./mock";
import { plannerState } from "./planner";

/** Watching a running project: the board. Every place where the owner acts opens its inbox item. */
type Open = (askId: string) => void;
const mark = (s: Cell["state"]) => (s === "done" ? "✓" : s === "needs" ? "" : s === "held" ? "" : s === "waiting" ? "…" : "");

export function StageStrip({ stages, onStart }: { stages: Stage[]; onStart?: () => void }) {
  return (
    <ol className="pj-strip" data-testid="stage-strip">
      {stages.map((s, i) => (
        <li key={s.id} className={s.state} data-testid={`stage-${s.id}`} data-state={s.state}>
          {i > 0 && <i className="ln" />}
          <span className="dt">{s.state === "done" ? <Icon n="check" /> : null}</span>
          <b>{s.name}</b>
          <small>{s.count}</small>
          {s.id === "plan" && onStart && <button type="button" className="btn sm" data-testid="start-planning" onClick={onStart}>Start planning</button>}
        </li>
      ))}
    </ol>
  );
}
export function Coordinator({ text, pid }: { text?: string; pid: string }) {
  const domain = useDomain();
  const planner = domain.standIn.planners[pid];
  const state = plannerState(domain.core.global.chats, planner?.chatId);
  const display = domain.source === "next" ? (state ? `Planner: ${state}` : "") : (text ?? "");
  if (!display) return null;
  return <div className="pj-coord" data-testid="coordinator"><i className="pj-dot" />{display}</div>;
}

/** The latest chat of a ticket: the worker whose name starts with its id. */
const chatOf = (ticket: string) =>
  [...bridge.get().snapshot.chats]
    .filter((c) => c.title.startsWith(ticket))
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0]?.id;
export function BoardView({ onOpen, pid }: { onOpen: Open; pid: string }) {
  const { p } = useProject(pid);
  const domain = useDomain();
  const snapshot = domain.core.projects[pid];
  const runStatuses = runStatusesOf(snapshot);
  const runs = runIndex(snapshot);
  const [open, setOpen] = useState<Record<string, boolean>>({ merged: false });
  const [showArchived, setShowArchived] = useState(false);
  const archived = new Set(domain.core.projects[pid]?.archivedTickets ?? []);
  const visibleTickets = p.tickets.filter((ticket) => archived.has(ticket.id) === showArchived);
  const empty = visibleTickets.length === 0;
  const isOpen = (g: string) => open[g] ?? true;
  return (
    <div className="pj-board" data-testid="view-board" data-count={p.tickets.length} data-source={p.source.kind}>
      <div className="pj-toolbar"><p className="pj-src" data-testid="board-source">{p.source.text}</p>
      <button type="button" className="btn sm" data-testid="board-archived-filter" aria-pressed={showArchived} onClick={() => setShowArchived(!showArchived)}>{showArchived ? "Show active tickets" : "Archived"}</button></div>
      <StageStrip stages={p.stages} onStart={domain.source === "next" && !runs.hasPlanningRun ? () => startChat.open({ kind: "project", id: pid }) : undefined} />
      <PlanChangeCount pid={pid} testid="board-plan-changes" />
      {runStatuses.length > 0 && (
        <section aria-label="Run status" data-testid="run-statuses">
          {runStatuses.map((status) => (
            <p key={status.id} role="status" data-testid={`run-status-${status.id}`}>
              <b>{status.title}:</b> {status.text}
              {status.chatId && <> <button className="mn-link" onClick={() => tabs.open(`chat:${status.chatId}`)}>Open chat</button></>}
            </p>
          ))}
        </section>
      )}
      {empty && (
        <p className="pj-empty" data-testid="board-empty">
          {showArchived ? "No archived tickets." : "No tickets."}
        </p>
      )}
      {!empty && (
        <table className="pj-table">
          <thead>
            <tr>
              <th>{p.source.kind === "linear" ? "Ticket" : p.source.kind === "github" ? "Issue" : "Work item"}</th>
              {p.cols.map((c) => (
                <th key={c.id} data-testid={`col-${c.id}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          {p.groups.map((g) => {
            const rows = visibleTickets.filter((t) => t.group === g.id);
            if (!rows.length) return null;
            const need = rows.filter((t) => Object.values(t.cells).some((c) => c.state === "needs")).length;
            return (
              <tbody key={g.id} data-testid={`group-${g.id}`}>
                <tr className="pj-grp">
                  <th colSpan={p.cols.length + 1}>
                    <button
                      aria-expanded={isOpen(g.id)}
                      data-testid={`group-toggle-${g.id}`}
                      onClick={() => setOpen({ ...open, [g.id]: !isOpen(g.id) })}
                    >
                      <Icon n="chevron" className={isOpen(g.id) ? "open" : ""} />
                      {g.label} <b>{rows.length}</b>
                      {need > 0 && g.id !== "merged" && (
                        <span className="pj-gneed">
                          <i className="mn-wdot" />
                          {need} {need === 1 ? "decision" : "decisions"}
                        </span>
                      )}
                    </button>
                  </th>
                </tr>
                {isOpen(g.id) &&
                  rows.map((t) => (
                    <tr key={t.id} data-testid={`row-${t.id}`}>
                      <th scope="row">
                        <div className="pj-ticket-title">{(domain.source === "next" ? t.chatId : chatOf(t.id)) ? (
                          <button className="pj-open" data-testid={`open-chat-${t.id}`} onClick={() => tabs.open(`chat:${domain.source === "next" ? t.chatId : chatOf(t.id)}`)}>{t.title}</button>
                        ) : t.title}</div>
                        <div className="pj-ticket-actions"><ItemActions itemId={t.id} projectId={pid} label={`Actions for ${t.title}`} /> <TicketChoice projectId={pid} ticketId={t.id} /></div>
                        {t.hold && <HeldBadge ticket={t.id} reason={t.hold} />}
                        <PlanChangeCount pid={pid} ticket={t.id} testid={`plan-changes-${t.id}`} />
                        {t.group === "queued" && domain.source === "next" && !runs.startedTickets.has(t.id) && <small>Starts when you press Start or approve the plan.</small>}
                        {t.dep && <small>after {t.dep}</small>}
                      </th>
                      {p.cols.map((c) => {
                        const cell = t.cells[c.id];
                        return (
                          <td key={c.id}>
                            {cell.state === "needs" && cell.ask ? (
                              <button
                                className="cell pj-need"
                                data-board-item
                                data-testid={`cell-${t.id}-${c.id}`}
                                data-state="needs"
                                onClick={() => onOpen(cell.ask!)}
                              >
                                <i className="mn-wdot" />
                                {cell.text}
                              </button>
                            ) : (
                              <div
                                className={`cell ${cell.state === "needs" ? "pj-need" : cell.state}`}
                                data-testid={`cell-${t.id}-${c.id}`}
                                data-state={cell.state}
                              >
                                {cell.state === "working" ? (
                                  <VerbPill verbs={cell.text} hue="cobalt" still />
                                ) : (
                                  <>
                                    <i>{mark(cell.state)}</i>
                                    {cell.text}
                                  </>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            );
          })}
        </table>
      )}
    </div>
  );
}
