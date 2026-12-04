export type Origin = "real" | "synthetic";

export interface ToolItem {
  id: string;
  name: string; // e.g. exec, mcp: mast-agent/read_chat
  label: string; // one-line summary shown on the chip
  input?: string;
  output?: string;
  status: "done" | "failed" | "denied";
  durMs: number;
  origin: Origin;
  recovered?: boolean; // failed, then retried successfully in the same turn
}

export type Block =
  | { kind: "table"; title: string; columns: { key: string; label: string; mono?: boolean }[]; rows: string[][]; total?: number }
  | { kind: "json"; title: string; data: unknown }
  | { kind: "code"; title: string; lang: string; code: string }
  | { kind: "diff"; title: string; files: { path: string; hunks: { header: string; lines: string[] }[] }[] }
  | { kind: "chart"; title: string; unit: string; series: { label: string; value: number }[] }
  | { kind: "broken"; title: string; raw: string };

export interface GateOption {
  key: string;
  label: string;
  hotkey?: string;
  danger?: boolean;
  primary?: boolean;
}
export interface Gate {
  id: string;
  title: string;
  detail: string;
  node: string;
  options: GateOption[];
  allowEdit?: boolean;
  allowText?: boolean;
  destructive?: boolean;
  autoRule?: string; // resolved without a person: "auto-approved by rule <name>"
  recorded: { optionKey: string; text?: string };
}

export type Card =
  | { kind: "artifact"; title: string; ref: string; detail: string }
  | { kind: "worker"; title: string; status: "running" | "done"; detail: string }
  | { kind: "error"; title: string; detail: string };

// ---- D6 display cards ----
export type Tone = "run" | "gate" | "err" | "ok" | "idle";
export type RowState = "waiting" | "failing" | "running" | "done" | "idle";
export interface StatusRow {
  state: RowState;
  title: string;
  sub?: string;
  chip?: string;
  age?: string;
}
export interface NeedRow {
  kind: "Question" | "Approval" | "Ready to merge";
  title: string;
  owner: string;
  age: string;
}
export type Section =
  | { t: "rows"; title?: string; rows: StatusRow[] }
  | { t: "needs"; title?: string; rows: NeedRow[] }
  | { t: "kv"; title?: string; rows: [string, string][] }
  | { t: "progress"; label?: string; done: number; total: number; elapsed: string; eta: string | null }
  | { t: "table"; title?: string; columns: string[]; rows: string[][]; mono?: number[] }
  | { t: "checklist"; title?: string; items: { label: string; state: "done" | "fail" | "pending" | "skipped"; detail?: string }[] }
  | { t: "compare"; title?: string; rows: { label: string; before: number; after: number; unit: string; good: "up" | "down" }[] }
  | { t: "options"; question: string; options: { label: string; hint?: string }[] };
export interface DisplayCard {
  tool: string; // display_status, display_job, show, …
  title: string;
  state: { tone: Tone; label: string };
  line?: string; // the state line, first thing under the title
  asOf: string; // the one time stamp
  pills?: { label: string; n: number; tone: Tone }[];
  sections: Section[];
  footnote?: string; // unavailable sources, folded
  note?: string; // agent note (≤140 chars, italic)
  agentFilled?: boolean;
}

export type PartBody =
  | { kind: "text"; text: string; truncated?: boolean }
  | { kind: "display"; display: DisplayCard }
  | { kind: "reasoning"; text: string; secs: number }
  | { kind: "tools"; items: ToolItem[] }
  | { kind: "block"; block: Block }
  | { kind: "gate"; gate: Gate }
  | { kind: "card"; card: Card };
export type Part = PartBody & { origin: Origin };

export interface Msg {
  id: string;
  role: "user" | "assistant";
  time: string;
  parts: Part[];
  attachments?: { name: string; kind: "image" | "file" }[];
}

export interface Worker {
  id: string;
  title: string;
  text: string;
  tools: string[];
  truncated?: boolean;
}
export interface Session {
  workers?: Worker[];
  title: string;
  source: { chat: string; note: string };
  model: string;
  contextUsed: number;
  contextMax: number;
  messages: Msg[];
}
