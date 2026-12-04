/** The engine's display card (version 2): a state line and typed rows. Older cards (version 1) carry text rows in sections. */
export type CardState = "working" | "waiting" | "failed" | "done" | "idle" | "neutral";
export interface CardLink {
  title: string;
  target: string;
}
export type CardRow =
  | { type: "status"; state: CardState; label: string; detail?: string | null; link?: CardLink | null }
  | { type: "keyValue"; key: string; value: string }
  | { type: "progress"; label: string; done: number; total: number; elapsed?: string | null; eta?: string | null }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "checklist"; items: { label: string; done: boolean; detail?: string | null }[] }
  | { type: "compare"; label: string; before: number; after: number; unit: string; better?: "lower" | "higher" | "neutral" }
  | { type: "options"; question: string; options: { id: string; label: string }[]; recommended?: string | null; actionId?: string | null };
export interface DisplayCardData {
  version?: number;
  kind: string;
  stateLine: string;
  rows: CardRow[];
  /** "ok" or "partial". */
  state?: string;
  asOf?: string;
  capturedAtMillis?: number;
}
interface LegacyRow {
  text?: string;
  links?: { label: string; target: string }[];
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Read a card part's JSON; null when it is not a card we can draw. Version 1 text rows become key-value or status rows. */
export function readCard(raw: unknown): DisplayCardData | null {
  if (!isObject(raw) || typeof raw.kind !== "string") return null;
  const stateLine = typeof raw.stateLine === "string" ? raw.stateLine : "";
  const base = {
    version: Number(raw.version) || undefined,
    kind: raw.kind,
    stateLine,
    state: raw.state as string | undefined,
    asOf: raw.asOf as string | undefined,
  };
  if (Array.isArray(raw.rows)) return { ...base, rows: raw.rows.filter((r) => isObject(r) && typeof r.type === "string") as CardRow[] };
  if (Array.isArray(raw.sections)) {
    const rows: CardRow[] = [];
    for (const s of raw.sections as { rows?: LegacyRow[] }[]) {
      for (const r of s.rows ?? []) {
        const text = (r.text ?? "")
          .replace(/^- /, "")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .trim();
        if (!text) continue;
        const link = r.links?.[0];
        const kv = text.match(/^([^:]{1,40}):\s*(.+)$/);
        if (link) rows.push({ type: "status", state: "neutral", label: text, link: { title: "Open", target: link.target } });
        else if (kv) rows.push({ type: "keyValue", key: kv[1], value: kv[2] });
        else rows.push({ type: "keyValue", key: "Detail", value: text });
      }
    }
    return { ...base, rows };
  }
  return { ...base, rows: [] };
}
