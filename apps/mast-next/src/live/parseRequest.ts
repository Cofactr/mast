export interface Parsed {
  /** The text with metadata and web addresses taken out. */
  text: string;
  meta: { label: string; value: string }[];
  links: { href: string; label: string }[];
}
const KEYS = ["Author", "Requested", "CI"];
const URL_RE = /https?:\/\/[^\s)>\]]+/g;
const linkLabel = (url: string) => {
  const pr = url.match(/\/pull\/(\d+)/);
  if (pr) return `PR #${pr[1]}`;
  const issue = url.match(/\/issues\/(\d+)/);
  return issue ? `Issue #${issue[1]}` : "Link";
};
/** Pull the "Author: … Requested: … CI: …" facts and the web addresses out of a long request, so the rest reads as a short description. */
export function parseRequest(raw0: string): Parsed {
  const { text: raw, data } = takeJson(raw0);
  const links: Parsed["links"] = [];
  const add = (href: string, label: string) => {
    if (!links.some((l) => l.href === href)) links.push({ href, label });
  };
  // [label](address): an artifact address opens in Mast, a web address stays a web address
  const marked = raw.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, target: string) => {
    const art = target.match(/^mast-artifact:(.+)$/);
    add(art ? `mast://open/artifact/${encodeURIComponent(art[1])}` : target, label);
    return " ";
  });
  let text = marked.replace(URL_RE, (u) => {
    const href = u.replace(/[.,;]+$/, "");
    add(href, linkLabel(href));
    return " ";
  });
  const meta: Parsed["meta"] = [];
  const keyAlt = KEYS.join("|");
  const re = new RegExp(`\\b(${keyAlt}):\\s*(\\S+)`, "g");
  text = text.replace(re, (_m, label: string, value: string) => {
    const v = value.trim();
    if (v) meta.push({ label, value: label === "Requested" ? v.replace(/T.*$/, "") : v });
    return " ";
  });
  const command = data && Array.isArray(data.argvPrefix) ? (data.argvPrefix as unknown[]).map(String).join(" ") : "";
  if (command) meta.push({ label: "Command", value: command });
  return { text: text.replace(/\s+/g, " ").trim(), meta, links };
}

/** A title as plain text: markdown marks and stray brackets removed. */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)\s]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/[[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether to offer Details: facts always count; links count only when the card has no More, so a card never shows both. */
export function moreEvidence(
  s: { decisions: { id: string; info: string | null; links: unknown[]; facts: unknown[] }[] },
  id: string,
): boolean {
  const d = s.decisions.find((x) => x.id === id);
  if (!d) return false;
  return d.facts.length > 0 || (d.links.length > 0 && !isLong(d.info ?? ""));
}

/** A JSON object written into the text (a proposed rule, for example) is taken out and returned as data. */
export function takeJson(raw: string): { text: string; data: Record<string, unknown> | null } {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return { text: raw, data: null };
  try {
    const data = JSON.parse(raw.slice(start, end + 1));
    return data && typeof data === "object" && !Array.isArray(data)
      ? { text: raw.slice(0, start) + raw.slice(end + 1), data }
      : { text: raw, data: null };
  } catch {
    return { text: raw, data: null };
  }
}
/** A request title as a plain question: "Review proposed approval rule: Codex: headless tests" becomes "Allow Codex to run headless tests?". */
export function plainQuestion(title: string): string {
  const m = title.match(/^Review proposed approval rule:\s*(.+?)\??$/i);
  if (!m) return title;
  const who = m[1].match(/^([\w .-]+?):\s+(.*)$/);
  return who ? `Allow ${who[1]} to run ${who[2]}?` : `Allow ${m[1]}?`;
}
/** Shorten at a word boundary, never inside a word. */
export function clipWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(" ", max);
  return `${text.slice(0, cut > max / 2 ? cut : max).trimEnd()}…`;
}
/** A text is clipped at CLIP characters, and only when that hides at least 60 more, so More always reveals something. */
export const CLIP = 190;
export const isLong = (raw: string) => parseRequest(raw).text.length > CLIP + 60;
/** The first sentences that fit, so a text never ends mid-sentence. */
export function firstSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const s of text.match(/[^.!?]+[.!?]+(\s+|$)/g) ?? []) {
    if ((out + s).length > max && out) break;
    out += s;
  }
  return out && out.length <= max * 1.4 ? out.trim() : clipWords(text, max);
}
