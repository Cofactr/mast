import { useEffect, useState } from "react";
import { transport } from "../api/bridge";
import type { Transcript } from "../api/contract";
import type { Msg } from "../concepts/chat/Chat";

interface Part {
  kind?: string;
  text?: string;
  call?: { kind?: string; command?: unknown; name?: unknown; tool?: unknown };
  questions?: { question?: string }[];
  resolved?: unknown;
}
interface Message {
  role?: string;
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
    const text = parts
      .filter((p) => p.kind === "text" || p.kind === "card")
      .map((p) => p.text ?? "")
      .filter(Boolean)
      .join("\n\n");
    const log = parts.filter((p) => p.kind === "tool").map((p) => callName(p.call));
    const asks = parts
      .filter((p) => p.kind === "input" && !p.resolved)
      .map((p) => `Waiting on you: ${p.questions?.[0]?.question ?? "a question"}`);
    if (m.role === "user") {
      if (text) out.push({ id: i, who: "you", text });
      return;
    }
    const full = [text, ...asks].filter(Boolean).join("\n\n");
    if (full || log.length) out.push({ id: i, who: "agent", text: full || undefined, log: log.length ? log : undefined });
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
