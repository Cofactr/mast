import type { Transcript } from "../api/contract";
import type { Msg } from "../concepts/chat/Chat";
import { readCard, type DisplayCardData } from "./cardTypes";
import type { ToolStep } from "./ToolLog";

export interface InputQuestion {
  id: string;
  header?: string;
  question: string;
  options?: string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
}
/** An agent's open prompt: the last assistant message's unresolved input part. */
export interface OpenInput {
  requestId: string;
  questions: InputQuestion[];
}
interface Part {
  message?: string;
  requestId?: string;
  kind?: string;
  text?: string;
  call?: { kind?: string; command?: unknown; name?: unknown; tool?: unknown };
  output?: unknown;
  isError?: boolean;
  card?: unknown;
  questions?: InputQuestion[];
  resolved?: unknown;
  path?: string;
  name?: string;
}
interface Message {
  id?: string;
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
    let text = parts
      .filter((p) => p.kind === "text" || (p.kind === "card" && !readCard(p.card)))
      .map((p) => p.text ?? "")
      .filter(Boolean)
      .join("\n\n");
    const images = parts.filter((p) => p.kind === "image" && p.path).map((p) => ({ path: p.path!, name: (p.name ?? "Image").split(/[\\/]/).pop() || "Image" }));
    if (m.role === "user") {
      const marker = "\n\nAttached images (local files — open them to view):\n";
      const at = text.indexOf(marker);
      if (at >= 0) {
        const paths = text.slice(at + marker.length).split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim());
        images.push(...paths.map((path) => ({ path, name: (path.split("/").pop() ?? "Image").replace(/^[a-f0-9]{8}-/i, "") })));
        text = text.slice(0, at);
        if (text === "See the attached image(s).") text = "";
      }
    }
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
      if (text || images.length) out.push({ id: i, who: "you", text, images, queued: m.status === "queued" || undefined });
      return;
    }
    const error = parts.find((p) => p.kind === "error");
    const full = [text, ...asks].filter(Boolean).join("\n\n");
    const cards = display.filter((c): c is DisplayCardData => !!c);
    if (full || steps.length || cards.length || error || images.length)
      out.push({
        id: i,
        who: "agent",
        text: full || undefined,
        images,
        display: cards.length ? cards : undefined,
        steps: steps.length ? steps : undefined,
        error: error ? (error.message ?? "The turn ended with an error.") : undefined,
        entryId: m.id,
      });
  });
  return out;
}
/** The prompt the agent is waiting on, if the latest assistant message carries one. */
export function openInput(messages: unknown[]): OpenInput | null {
  const last = [...(messages as Message[])].reverse().find((m) => m.role === "assistant");
  const part = last?.parts?.find((p) => p.kind === "input" && !p.resolved && p.requestId && p.questions?.length);
  return part ? { requestId: part.requestId!, questions: part.questions! } : null;
}
