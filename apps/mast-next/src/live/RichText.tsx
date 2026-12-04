import { Fragment, useState, type ReactNode } from "react";
import { parseRequest } from "./parseRequest";
import "./live.css";

/** Bold and code in plain text, lightly; anything else stays as written. */
export function Inline({ text }: { text: string }): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) =>
    p.startsWith("**") && p.endsWith("**") && p.length > 4 ? (
      <b key={i}>{p.slice(2, -2)}</b>
    ) : p.startsWith("`") && p.endsWith("`") && p.length > 2 ? (
      <code key={i}>{p.slice(1, -1)}</code>
    ) : (
      <Fragment key={i}>{p}</Fragment>
    ),
  );
}
/** A request's description, kept short: two lines until expanded, web addresses as links, and Author, Requested and CI as quiet metadata. With `expanded` the caller owns the More control. */
export function RichText({ text, clamp = true, expanded }: { text: string; clamp?: boolean; expanded?: boolean }) {
  const [own, setOwn] = useState(false);
  const open = expanded ?? own;
  const p = parseRequest(text);
  const long = p.text.length > 140;
  return (
    <div className="mn-rich" data-testid="rich-text">
      {p.text && (
        <p className={clamp && long && !open ? "mn-rich-text clamp" : "mn-rich-text"}>
          <Inline text={p.text} />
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
