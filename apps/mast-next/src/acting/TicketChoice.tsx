import { useEffect, useState } from "react";
import { defaultModel, useActions, type HarnessOption, type ModelChoice } from "../api/actions";
import { useDomain } from "../api/domain";
import { nextApi } from "../api/engine";

/** The choice is for future chats; an existing shared ticket chat keeps its configuration. */
export function TicketChoice({ projectId, ticketId }: { projectId: string; ticketId: string }) {
  const domain = useDomain();
  const { api } = useActions();
  const snapshot = domain.core.projects[projectId];
  const ticket = snapshot?.tickets.find((value) => value.id === ticketId);
  const [harnesses, setHarnesses] = useState<HarnessOption[]>([]);
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const harness = ticket?.chatConfig?.harness ?? "";
  const model = ticket?.chatConfig?.model ?? "";
  useEffect(() => { if (expanded) void api?.harnesses().then(setHarnesses, () => setHarnesses([])); }, [api, expanded]);
  useEffect(() => { if (!expanded || !harness) { setModels([]); return; } void api?.models(harness).then(setModels, () => setModels([])); }, [api, harness, expanded]);
  if (!ticket || domain.source !== "next") return null;
  const ticketRunIds = new Set(snapshot.runs.filter((run) => run.ticketId === ticketId).map((run) => run.id));
  const session = snapshot.chatSessions?.find((value) => ticketRunIds.has(value.runId) && value.chatKey === "ticket" && !value.ended);
  const chat = snapshot.chats.find((value) => value.id === session?.chatId);
  const save = async (nextHarness: string, nextModel: string) => {
    setError("");
    try {
      const selectedModel = nextHarness && !nextModel && nextHarness !== harness ? defaultModel(await api!.models(nextHarness))?.id ?? null : nextModel || null;
      await nextApi.itemAction({ type: "setTicketChatConfig", ticketId, config: nextHarness ? { harness: nextHarness, model: selectedModel, reasoning: null, modelOptions: {} } : null, operationId: `ticket-config-${crypto.randomUUID()}` });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the ticket choice."); }
  };
  return <span data-testid={`ticket-choice-${ticketId}`}>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Agent choice</button>{" "}
    {expanded && <><label>Agent <select aria-label={`Agent for ${ticket.title}`} value={harness} onChange={(event) => void save(event.target.value, "")}><option value="">Project default</option>{harnesses.map((value) => <option key={value.id} value={value.id}>{value.label}</option>)}</select></label>{" "}
    {harness && <label>Model <select aria-label={`Model for ${ticket.title}`} value={model} onChange={(event) => void save(harness, event.target.value)}><option value="">Project default</option>{models.map((value) => <option key={value.id} value={value.id}>{value.label}</option>)}</select></label>}</>}
    {chat && <span role="status" data-testid={`ticket-choice-pinned-${ticketId}`}> This ticket's current chat keeps {chat.harness} · {chat.model}; changes apply to a new chat.</span>}
    {error && <span role="alert"> {error}</span>}
  </span>;
}
