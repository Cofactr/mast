import { useEffect, useState } from "react";
import { transport } from "../api/bridge";
import type { Transcript } from "../api/contract";
import type { Msg } from "../concepts/chat/Chat";
import { readCard, type DisplayCardData } from "./cardTypes";
import type { ToolStep } from "./ToolLog";

interface Part {
  kind?: string;
  text?: string;
  call?: { kind?: string; command?: unknown; name?: unknown; tool?: unknown };
  output?: unknown;
  isError?: boolean;
  card?: unknown;
  questions?: { question?: string }[];
  resolved?: unknown;
}
interface Message {
  role?: string;
  status?: string;
  parts?: Part[];
}
const callName = (c: Part["call"]) => {
  if (!c) return "step";
  const label = [c.name, c.tool, c.command].find((x) => typeof x === "string") as string | undefined;
  return (label ?? c.kind ?? "step").split("\n")[0].slice(0, 90);
};
/** Engine transcript messages as the chat's cards: your text, the agent's text, the tool steps folded into a log, and open questions as a line. */
export function toMsgs(messages: unknown[]): Msg[] {
  const out: Msg[] = [];
  (messages as Message[]).forEach((m, i) => {
    const parts = m.parts ?? [];
    const display = parts.filter((p) => p.kind === "card").map((p) => readCard(p.card));
    const text = parts
      .filter((p) => p.kind === "text" || (p.kind === "card" && !readCard(p.card)))
      .map((p) => p.text ?? "")
      .filter(Boolean)
      .join("\n\n");
    const steps: ToolStep[] = parts
      .filter((p) => p.kind === "tool")
      .map((p) => ({
        label: callName(p.call),
        output: typeof p.output === "string" ? p.output.replace(/\n+$/, "") : p.output == null ? "" : JSON.stringify(p.output),
        failed: !!p.isError,
      }));
    const asks = parts
      .filter((p) => p.kind === "input" && !p.resolved)
      .map((p) => `Waiting on you: ${p.questions?.[0]?.question ?? "a question"}`);
    if (m.role === "user") {
      if (text) out.push({ id: i, who: "you", text, queued: m.status === "queued" || undefined });
      return;
    }
    const full = [text, ...asks].filter(Boolean).join("\n\n");
    const cards = display.filter((c): c is DisplayCardData => !!c);
    if (full || steps.length || cards.length)
      out.push({
        id: i,
        who: "agent",
        text: full || undefined,
        display: cards.length ? cards : undefined,
        steps: steps.length ? steps : undefined,
      });
  });
  return out;
}
/** Stream a chat's transcript while the tab is open; the stream stops when the tab closes. */
export function useTranscript(chatId: string): { msgs: Msg[]; pending: boolean; ready: boolean } {
  const [t, setT] = useState<Transcript | null>(null);
  useEffect(() => {
    setT(null);
    return transport.api?.watchTranscript?.(chatId, setT);
  }, [chatId]);
  return { msgs: t ? toMsgs(t.messages) : [], pending: t?.historyPending ?? false, ready: t !== null };
}
