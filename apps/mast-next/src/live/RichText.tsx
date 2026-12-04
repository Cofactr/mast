import { useState } from "react";
import { parseRequest } from "./parseRequest";
import "./live.css";

/** A request's description, kept short: two lines with More, web addresses as links, and Author, Requested and CI as quiet metadata. */
export function RichText({ text, clamp = true }: { text: string; clamp?: boolean }) {
  const [open, setOpen] = useState(false);
  const p = parseRequest(text);
  const long = p.text.length > 140;
  return (
    <div className="mn-rich" data-testid="rich-text">
      {p.text && <p className={clamp && long && !open ? "mn-rich-text clamp" : "mn-rich-text"}>{p.text}</p>}
      {clamp && long && (
        <button
          className="mn-rich-more"
          data-testid="rich-more"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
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
