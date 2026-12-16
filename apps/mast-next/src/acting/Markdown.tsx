import { Fragment, type ReactNode } from "react";
import "./live.css";

const href = (t: string) => {
  const art = t.match(/^mast-artifact:(.+)$/);
  return art ? `mast://open/artifact/${encodeURIComponent(art[1])}` : t;
};
/** Bold, code and links inside one line. */
export function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g).map((p, i) => {
    const link = p.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (link)
      return (
        <a key={i} className="mn-link" href={href(link[2])} {...(/^https?:/.test(link[2]) ? { target: "_blank", rel: "noreferrer" } : {})}>
          {link[1]}
        </a>
      );
    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) return <b key={i}>{p.slice(2, -2)}</b>;
    if (p.startsWith("`") && p.endsWith("`") && p.length > 2) return <code key={i}>{p.slice(1, -1)}</code>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}
/** "1. a 2. b 3. c" written on one line becomes a list. */
const split = (t: string) => {
  let out = t;
  if (/(^|\s)1\.\s.*\s2\.\s/.test(out)) out = out.replace(/\s(\d+)\.\s+(?=\S)/g, "\n$1. ");
  // "Open questions: - a - b" written on one line becomes bullets
  if ((out.match(/\s-\s(?=[A-Z`*[])/g) ?? []).length >= 2) out = out.replace(/\s-\s(?=[A-Z`*[])/g, "\n- ");
  return out;
};
/** Paragraphs, bullet lists and numbered lists, with light inline marks. Not a full Markdown renderer. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const Tag = list.ordered ? "ol" : "ul";
    blocks.push(
      <Tag key={blocks.length}>
        {list.items.map((it, i) => (
          <li key={i}>{inline(it)}</li>
        ))}
      </Tag>,
    );
    list = null;
  };
  let code: string[] | null = null;
  for (const raw of (text.includes("```") ? text : split(text)).split("\n")) {
    if (/^\s*```/.test(raw)) {
      if (code) { blocks.push(<pre key={blocks.length}><code>{code.join("\n")}</code></pre>); code = null; }
      else { flush(); code = []; }
      continue;
    }
    if (code) { code.push(raw); continue; }
    const line = raw.trim();
    const num = line.match(/^\d+\.\s+(.*)$/);
    const bul = line.match(/^[-*]\s+(.*)$/);
    if (num || bul) {
      const ordered = !!num;
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push((num ?? bul)![1]);
    } else {
      flush();
      if (line) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
    }
  }
  flush();
  if (code) blocks.push(<pre key={blocks.length}><code>{code.join("\n")}</code></pre>);
  return (
    <div className="mn-md" data-testid="markdown">
      {blocks}
    </div>
  );
}

export const Inline = ({ text }: { text: string }) => <>{inline(text)}</>;
