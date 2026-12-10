import type { ProjectSnapshot } from "../../../api/generated/ProjectSnapshot";

type TicketCommand = { id: string; title: string; archived: boolean };
const cache = new WeakMap<ProjectSnapshot, TicketCommand[]>();
export function ticketCommands(snapshot: ProjectSnapshot): TicketCommand[] {
  const cached = cache.get(snapshot);
  if (cached) return cached;
  const archived = new Set(snapshot.archivedTickets ?? []);
  const commands = snapshot.tickets.map((ticket) => ({ id: ticket.id, title: ticket.title, archived: archived.has(ticket.id) }));
  cache.set(snapshot, commands);
  return commands;
}
