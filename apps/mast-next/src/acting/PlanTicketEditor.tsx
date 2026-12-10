import { useEffect, useState } from "react";
import { domainActions } from "../api/domain";
import type { ProposedTicket } from "../api/generated/ProposedTicket";

export function PlanTicketEditor({ askId, proposal }: { askId: string; proposal: ProposedTicket[] }) {
  const revision = JSON.stringify(proposal);
  const [history, setHistory] = useState<ProposedTicket[][]>(() => [structuredClone(proposal)]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => { setHistory([structuredClone(proposal)]); setError(""); }, [revision]);
  const tickets = history[history.length - 1];
  const change = (next: ProposedTicket[]) => setHistory((previous) => [...previous, next]);
  const update = (key: string, patch: Partial<ProposedTicket>) => change(tickets.map((ticket) => ticket.key === key ? { ...ticket, ...patch } : ticket));
  const approve = async () => {
    setSending(true); setError("");
    try {
      const result = await domainActions().approvePlan(askId, proposal, tickets);
      if (result.status === "confirmationRequired") setError("Press Approve again to confirm.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not approve the plan."); }
    finally { setSending(false); }
  };
  return (
    <section className="ix-plan-tickets" aria-label="Proposed tickets" onClick={(event) => event.stopPropagation()}>
      <h4>Proposed tickets</h4>
      {tickets.map((ticket) => (
        <fieldset key={ticket.key}>
          <legend>{ticket.key}</legend>
          <label>Title <input aria-label={`Title for ${ticket.key}`} value={ticket.title} onChange={(event) => update(ticket.key, { title: event.target.value })} /></label>
          <label>Description <textarea aria-label={`Description for ${ticket.key}`} value={ticket.description} onChange={(event) => update(ticket.key, { description: event.target.value })} /></label>
          <div>Depends on {tickets.filter((other) => other.key !== ticket.key).map((other) => (
            <label key={other.key}><input type="checkbox" checked={ticket.dependsOn.includes(other.key)} onChange={(event) => update(ticket.key, { dependsOn: event.target.checked ? [...ticket.dependsOn, other.key] : ticket.dependsOn.filter((key) => key !== other.key) })} />{other.title || other.key}</label>
          ))}</div>
          <button type="button" onClick={() => change(tickets.filter((entry) => entry.key !== ticket.key).map((entry) => ({ ...entry, dependsOn: entry.dependsOn.filter((key) => key !== ticket.key) })))}>Remove {ticket.key}</button>
        </fieldset>
      ))}
      <button type="button" onClick={() => change([...tickets, { key: `ticket-${crypto.randomUUID()}`, title: "", description: "", dependsOn: [] }])}>Add ticket</button>
      <button type="button" disabled={history.length < 2} onClick={() => setHistory((previous) => previous.slice(0, -1))}>Undo</button>
      <button type="button" data-testid={`option-${askId}-approved`} disabled={sending} onClick={() => void approve()}>Approve and create tickets</button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
