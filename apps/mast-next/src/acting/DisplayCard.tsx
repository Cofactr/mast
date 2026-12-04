import { useBridge } from "../api/bridge";
import { tabs } from "../concepts/next/tabs";
import type { Snapshot } from "../api/contract";
import type { CardLink, CardRow, DisplayCardData } from "./cardTypes";
import "./cards.css";

type Resolved = { kind: "tab"; tab: string } | { kind: "href"; href: string; external: boolean } | { kind: "none" };
/** A link inside a card opens the matching tab when its target is in the snapshot; otherwise it is an "Open in Mast" link. */
export function resolveTarget(target: string, s: Snapshot): Resolved {
  if (target.startsWith("https://") || target.startsWith("http://")) return { kind: "href", href: target, external: true };
  const chat = target.match(/chat\/([^/?#]+)/);
  if (target.startsWith("mast://") && chat) {
    const id = decodeURIComponent(chat[1]);
    return s.chats.some((c) => c.id === id) ? { kind: "tab", tab: `chat:${id}` } : { kind: "href", href: target, external: false };
  }
  if (target.startsWith("mast-item:")) {
    const item = s.items.find((i) => i.itemRef === target || `mast-item:${i.id}` === target);
    if (item?.projectId && s.projects.some((p) => p.id === item.projectId)) return { kind: "tab", tab: `project:${item.projectId}` };
    return item?.itemUrl ? { kind: "href", href: item.itemUrl, external: false } : { kind: "none" };
  }
  if (target.startsWith("mast-artifact:"))
    return { kind: "href", href: `mast://open/artifact/${encodeURIComponent(target.slice(14))}`, external: false };
  return target.startsWith("mast://") ? { kind: "href", href: target, external: false } : { kind: "none" };
}
export function CardLinkView({ link, label }: { link: CardLink; label?: string }) {
  const { snapshot } = useBridge();
  const r = resolveTarget(link.target, snapshot);
  const text = label ?? link.title;
  if (r.kind === "tab")
    return (
      <button className="mn-link" data-testid="card-link" data-tab={r.tab} onClick={() => tabs.open(r.tab)}>
        {text}
      </button>
    );
  if (r.kind === "href")
    return (
      <a className="mn-link" data-testid="card-link" href={r.href} {...(r.external ? { target: "_blank", rel: "noreferrer" } : {})}>
        {r.external ? text : "Open in Mast"}
      </a>
    );
  return null;
}
const DOT: Record<string, string> = { working: "run", waiting: "wait", failed: "bad", done: "ok", idle: "idle", neutral: "idle" };
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));
function Row({ row }: { row: CardRow }) {
  switch (row.type) {
    case "status":
      return (
        <div className="mn-dc-row mn-dc-status" data-row="status">
          <i className={`mn-dc-dot ${DOT[row.state] ?? "idle"}`} title={row.state} />
          <span>{row.label}</span>
          {row.detail && <span className="mut">{row.detail}</span>}
          {row.link && <CardLinkView link={row.link} />}
        </div>
      );
    case "keyValue":
      return (
        <div className="mn-dc-row mn-dc-kv" data-row="keyValue">
          <span className="mut">{row.key}</span>
          <span>{row.value}</span>
        </div>
      );
    case "progress": {
      const pct = row.total ? Math.min(100, Math.round((row.done / row.total) * 100)) : 0;
      return (
        <div className="mn-dc-row mn-dc-progress" data-row="progress">
          <span>{row.label}</span>
          <span
            className="mn-dc-bar"
            role="progressbar"
            aria-label={row.label}
            aria-valuemin={0}
            aria-valuenow={row.done}
            aria-valuemax={row.total}
          >
            <span style={{ width: `${pct}%` }} />
          </span>
          <span className="mut">
            {row.done} of {row.total}
            {row.elapsed ? ` · ${row.elapsed}` : ""}
            {row.eta ? ` · ${row.eta} left` : ""}
          </span>
        </div>
      );
    }
    case "table":
      return (
        <table className="mn-dc-table" data-row="table">
          <thead>
            <tr>
              {row.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {row.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "checklist":
      return (
        <ul className="mn-dc-check" data-row="checklist">
          {row.items.map((it, i) => (
            <li key={i} className={it.done ? "done" : ""}>
              <i aria-hidden="true">{it.done ? "✓" : "○"}</i>
              <span>{it.label}</span>
              {it.detail && <span className="mut">{it.detail}</span>}
            </li>
          ))}
        </ul>
      );
    case "compare": {
      const d = row.after - row.before;
      const good = row.better === "lower" ? d < 0 : row.better === "higher" ? d > 0 : null;
      return (
        <div className="mn-dc-row mn-dc-compare" data-row="compare">
          <span>{row.label}</span>
          <span>
            {fmt(row.before)} → {fmt(row.after)} {row.unit}
          </span>
          <span className={good === null ? "mut" : good ? "mn-dc-good" : "mn-dc-worse"}>
            {d > 0 ? "+" : ""}
            {fmt(d)}
          </span>
        </div>
      );
    }
    case "options":
      return (
        <div className="mn-dc-options" data-row="options">
          <b>{row.question}</b>
          <ul>
            {row.options.map((o) => (
              <li key={o.id}>
                {o.label}
                {row.recommended === o.id && <span className="mut"> · recommended</span>}
              </li>
            ))}
          </ul>
        </div>
      );
  }
}
/** A display card from the engine's display_* tools: the state line on top, then its rows, read-only. */
export function DisplayCard({ card }: { card: DisplayCardData }) {
  return (
    <section className="mn-dc" data-testid={`display-card-${card.kind}`} data-kind={card.kind}>
      <header>
        <b>{card.stateLine}</b>
        {card.state === "partial" && <span className="mut"> · partial</span>}
      </header>
      {card.rows.map((r, i) => (
        <Row key={i} row={r} />
      ))}
      {card.asOf && <footer className="mut">As of {card.asOf}</footer>}
    </section>
  );
}
