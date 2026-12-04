import { useState, type ReactNode } from "react";
import { useWorkspaceSearch } from "./useWorkspaceSearch";
import type { Section } from "./searchState";
import "./search.css";

const SHOWN = 5;
/** Copy text and say so on the button for a moment. Mast Next has no file viewer, so a result is something to copy. */
function Copy({ text, label, testid }: { text: string; label: string; testid?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      className="mn-link"
      aria-label={`Copy ${label}`}
      data-testid={testid}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => setState("copied"),
          () => setState("failed"),
        );
        setTimeout(() => setState("idle"), 1500);
      }}
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn’t copy" : "Copy"}
    </button>
  );
}
function Block<T>({ title, id, s, row }: { title: string; id: string; s: Section<T>; row: (t: T, i: number) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (s.status === "idle") return null;
  const shown = all ? s.items : s.items.slice(0, SHOWN);
  return (
    <section className="mn-search-sec" data-testid={`search-${id}`} data-status={s.status} aria-label={title}>
      <h4>
        {title}
        {s.status === "done" && (
          <small>
            {" "}
            {s.items.length}
            {s.truncated ? "+" : ""}
          </small>
        )}
        {s.status === "searching" && <small> Searching…</small>}
      </h4>
      {s.status === "error" && (
        <p className="mut" role="alert" data-testid={`search-${id}-error`}>
          {s.message ?? "The search failed."}
        </p>
      )}
      {s.status === "done" && s.items.length === 0 && <p className="mut">No matches.</p>}
      <ul>{shown.map((t, i) => row(t, i))}</ul>
      {s.items.length > SHOWN && (
        <button className="mn-link" data-testid={`search-${id}-more`} onMouseDown={(e) => e.preventDefault()} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${s.items.length}${s.truncated ? "+" : ""}`}
        </button>
      )}
    </section>
  );
}
const mark = (text: string, ranges: [number, number][]) => {
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a < at || b > text.length) continue;
    out.push(text.slice(at, a), <mark key={a}>{text.slice(a, b)}</mark>);
    at = b;
  }
  out.push(text.slice(at));
  return out;
};

/** ⌘K under the commands: files, content, symbols and history of the selected chat's checkout. */
export function SearchSections({ chatId, query }: { chatId: string | null; query: string }) {
  const s = useWorkspaceSearch(chatId, query);
  if (!query.trim()) return null;
  if (!s.available)
    return (
      <p className="mut mn-search-hint" data-testid="search-not-yet">
        Workspace search is not available in Mast Next yet.
      </p>
    );
  if (!chatId)
    return (
      <p className="mut mn-search-hint" data-testid="search-no-chat">
        Open a chat to search its workspace.
      </p>
    );
  return (
    <div className="mn-search" data-testid="workspace-search">
      <Block
        title="Files"
        id="files"
        s={s.files}
        row={(f) => (
          <li key={f.path}>
            <span>{f.path}</span>
            <Copy text={f.path} label={f.path} />
          </li>
        )}
      />
      <Block
        title="Content"
        id="content"
        s={s.content}
        row={(m, i) => (
          <li key={`${m.path}:${m.line}:${i}`}>
            <span>
              <b>
                {m.path}:{m.line}
              </b>{" "}
              <code>{mark(m.preview, m.ranges)}</code>
            </span>
            <Copy text={`${m.path}:${m.line}`} label={`${m.path} line ${m.line}`} />
          </li>
        )}
      />
      <Block
        title="Symbols"
        id="symbols"
        s={s.symbols}
        row={(m) => (
          <li key={`${m.path}:${m.symbol.name}:${m.symbol.startLine}`}>
            <span>
              <b>{m.symbol.name}</b> <small>{m.symbol.kind}</small> {m.path}:{m.symbol.startLine}
            </span>
            <Copy text={`${m.path}:${m.symbol.startLine}`} label={m.symbol.name} />
          </li>
        )}
      />
      <Block
        title="History"
        id="history"
        s={s.history}
        row={(c) => (
          <li key={c.sha}>
            <span>
              {c.subject}{" "}
              <small>
                {c.sha.slice(0, 7)} · {c.authorName} · {c.authoredAt.slice(0, 10)}
              </small>
            </span>
            <Copy text={c.sha} label={c.sha.slice(0, 7)} />
          </li>
        )}
      />
    </div>
  );
}
