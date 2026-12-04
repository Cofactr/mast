import { useState } from "react";
import { Inline } from "./Markdown";
import { clipWords, CLIP, parseRequest } from "./parseRequest";
import "./live.css";

/** A request's description, kept short: two lines until expanded, web addresses as links, and Author, Requested and CI as quiet metadata. With `expanded` the caller owns the More control. */
export function RichText({ text, clamp = true, expanded }: { text: string; clamp?: boolean; expanded?: boolean }) {
  const [own, setOwn] = useState(false);
  const open = expanded ?? own;
  const p = parseRequest(text);
  const long = p.text.length > CLIP + 60;
  return (
    <div className="mn-rich" data-testid="rich-text">
      {p.text && (
        <p className="mn-rich-text">
          <Inline text={clamp && long && !open ? clipWords(p.text, CLIP) : p.text} />
        </p>
      )}
      {expanded === undefined && clamp && long && (
        <button
          className="mn-rich-more"
          data-testid="rich-more"
          onClick={(e) => {
            e.stopPropagation();
            setOwn(!own);
          }}
        >
          {open ? "Less" : "More"}
        </button>
      )}
      {(p.meta.length > 0 || p.links.length > 0) && (
        <div className="mn-rich-meta">
          {p.meta.map((m) => (
            <span key={m.label}>
              {m.label} {m.value}
            </span>
          ))}
          {p.links.map((l) => (
            <a key={l.href} className="mn-link" href={l.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
              {l.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export { Inline };
